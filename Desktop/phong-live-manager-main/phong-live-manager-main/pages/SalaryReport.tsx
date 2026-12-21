import React, { useState, useMemo, useEffect } from 'react';
import { fetchLiveReports, fetchPersonnel, fetchStores, fetchVideoMetrics, fetchPerformanceReviews, savePerformanceReview } from '../services/dataService';
import { formatCurrency, matchNames } from '../utils/formatUtils';
import { LiveReport, Personnel, Store, VideoMetric } from '../types';
import {
  evaluate,
  FIXED_SHARE,
  HOST_MANAGER_ITEMS,
  HOST_VIDEO_TARGET,
  hostCommissionRate,
  hostGmvPoints,
  hostVideoPoints,
  PerformanceReview,
  PerfResult,
  ROLE_INFO,
  roleOf,
} from '../utils/performance';
import { isPartner, getPartnerId, isAdmin } from '../utils/permissionUtils';

export const SalaryReport: React.FC = () => {
  const [reports, setReports] = useState<LiveReport[]>([]);
  const [personnel, setPersonnel] = useState<Personnel[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const date = new Date();
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  });
  const [isLoading, setIsLoading] = useState(true);
  const [videos, setVideos] = useState<VideoMetric[]>([]);
  const [reviews, setReviews] = useState<Record<string, PerformanceReview>>({});
  const [scoring, setScoring] = useState<{ person: Personnel; draft: PerformanceReview } | null>(null);
  const [savingReview, setSavingReview] = useState(false);

  // Threshold values for color coding (可调整的阈值)
  const [kpiGreenThreshold, setKpiGreenThreshold] = useState(100); // KPI Green: >= 100%
  const [kpiYellowThreshold, setKpiYellowThreshold] = useState(80); // KPI Yellow: >= 80%

  // Salary status thresholds: GMV required per 1 million VND salary (每百万工资需要的GMV)
  const [gmvPerSalaryGreen, setGmvPerSalaryGreen] = useState(22); // Green: GMV > 22M per 1M salary (超过要求)
  const [gmvPerSalaryYellow, setGmvPerSalaryYellow] = useState(21); // Yellow: GMV = 21M per 1M salary (刚好达标/盈亏平衡)

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    setIsLoading(true);
    try {
      let [reportData, personnelData, storeData] = await Promise.all([
        fetchLiveReports(),
        fetchPersonnel(),
        fetchStores()
      ]);

      // Nếu là nhân viên có department "Đối tác", chỉ hiển thị stores được gán cho họ
      if (isPartner() && !isAdmin()) {
        const partnerId = getPartnerId();
        if (partnerId) {
          storeData = storeData.filter(s => s.partnerId === partnerId);
          const allowedStoreIds = storeData.map(s => s.id);
          reportData = reportData.filter(r => allowedStoreIds.includes(r.channelId));
        }
      }

      setReports(reportData);
      setPersonnel(personnelData);
      setStores(storeData);
      fetchVideoMetrics().then(setVideos).catch(() => setVideos([]));
    } catch (error) {
      console.error('Error loading data:', error);
    } finally {
      setIsLoading(false);
    }
  };

  // Manager scores for the selected month
  useEffect(() => {
    fetchPerformanceReviews(selectedMonth)
      .then(setReviews)
      .catch(() => setReviews({}));
  }, [selectedMonth]);

  // Videos filmed in the selected month, counted per host (HOST / person in charge)
  const videoCount = (name: string) =>
    videos.filter(
      v =>
        (v.uploadDate || '').slice(0, 7) === selectedMonth &&
        (matchNames(v.host, name) || matchNames(v.personInCharge, name))
    ).length;

  const perfOf = (item: { person: Personnel; baseSalary: number; kpiAchievement: number; totalGMV: number }): PerfResult & { videos: number } => {
    const vids = videoCount(item.person.fullName);
    return {
      ...evaluate({
        person: item.person,
        baseSalary: item.baseSalary,
        kpiPct: item.kpiAchievement,
        gmv: item.totalGMV,
        videos: vids,
        review: reviews[item.person.id || ''],
      }),
      videos: vids,
    };
  };

  const openScoring = (person: Personnel) => {
    const existing = reviews[person.id || ''];
    setScoring({ person, draft: { month: selectedMonth, personId: person.id || '', ...(existing || {}) } });
  };
  const saveScoring = async () => {
    if (!scoring) return;
    setSavingReview(true);
    try {
      const draft = { ...scoring.draft, reviewer: localStorage.getItem('currentUser') || '' };
      await savePerformanceReview(draft);
      setReviews(prev => ({ ...prev, [draft.personId]: draft }));
      setScoring(null);
    } catch (e: any) {
      alert(e?.message || 'Lưu không thành công (保存失败)');
    } finally {
      setSavingReview(false);
    }
  };

  // Filter reports by month
  const monthlyReports = useMemo(() => {
    const [year, month] = selectedMonth.split('-').map(Number);
    return reports.filter(report => {
      const reportDate = new Date(report.date);
      return reportDate.getFullYear() === year && reportDate.getMonth() + 1 === month;
    });
  }, [reports, selectedMonth]);

  // Calculate salary and revenue data for each personnel
  const salaryData = useMemo(() => {
    const dataMap: Record<string, {
      person: Personnel;
      totalGMV: number;
      totalAdCost: number;
      profit: number;
      roi: number;
      reportCount: number;
      baseSalary: number;
      kpiTarget: number;
      kpiAchievement: number;
      kpiStatus: 'green' | 'yellow' | 'red';
      salaryStatus: 'green' | 'yellow' | 'red';
      requiredGMV: number; // GMV required to cover salary (支付工资所需的GMV)
      gmvToSalaryRatio: number; // Actual GMV per 1M salary (实际每百万工资的GMV)
    }> = {};

    // Initialize with all personnel
    personnel.forEach(person => {
      dataMap[person.id || person.fullName] = {
        person,
        totalGMV: 0,
        totalAdCost: 0,
        profit: 0,
        roi: 0,
        reportCount: 0,
        baseSalary: person.monthlySalary?.[selectedMonth] ?? person.baseSalary ?? 0,
        kpiTarget: person.monthlyKPI?.[selectedMonth] ?? person.monthlyKPITarget ?? 0,
        kpiAchievement: 0,
        kpiStatus: 'red',
        salaryStatus: 'red',
        requiredGMV: 0,
        gmvToSalaryRatio: 0
      };
    });

    // Aggregate data from reports - tính theo hostName (tên host) thay vì reporter (người nhập)
    monthlyReports.forEach(report => {
      if (!report.hostName) return;

      // Find matching personnel - tìm theo hostName (sử dụng matchNames để xử lý khoảng trắng và ký tự đặc biệt)
      const matchingPerson = personnel.find(person => {
        return matchNames(report.hostName, person.fullName) ||
          matchNames(report.hostName, person.email);
      });

      if (matchingPerson) {
        const personId = matchingPerson.id || matchingPerson.fullName;
        if (!dataMap[personId]) {
          dataMap[personId] = {
            person: matchingPerson,
            totalGMV: 0,
            totalAdCost: 0,
            profit: 0,
            roi: 0,
            reportCount: 0,
            baseSalary: matchingPerson.monthlySalary?.[selectedMonth] ?? matchingPerson.baseSalary ?? 0,
            kpiTarget: matchingPerson.monthlyKPI?.[selectedMonth] ?? matchingPerson.monthlyKPITarget ?? 0,
            kpiAchievement: 0,
            kpiStatus: 'red',
            salaryStatus: 'red',
            requiredGMV: 0,
            gmvToSalaryRatio: 0
          };
        }

        const gmv = Number(report.gmv) || 0;
        const adCost = Number(report.adCost) || 0;

        dataMap[personId].totalGMV += gmv;
        dataMap[personId].totalAdCost += adCost;
        dataMap[personId].reportCount += 1;
      }
    });

    // Calculate metrics and status
    Object.values(dataMap).forEach(item => {
      item.profit = item.totalGMV - item.totalAdCost;
      item.roi = item.totalAdCost > 0 ? item.totalGMV / item.totalAdCost : 0;
      item.kpiAchievement = item.kpiTarget > 0 ? (item.totalGMV / item.kpiTarget) * 100 : 0;

      // KPI Status: Use dynamic thresholds
      if (item.kpiAchievement >= kpiGreenThreshold) {
        item.kpiStatus = 'green';
      } else if (item.kpiAchievement >= kpiYellowThreshold) {
        item.kpiStatus = 'yellow';
      } else {
        item.kpiStatus = 'red';
      }

      // Salary Status: Based on GMV-to-Salary ratio (基于GMV与工资的比率)
      // Calculate required GMV and actual ratio
      const salaryInMillions = item.baseSalary / 1_000_000; // Convert to millions
      item.requiredGMV = salaryInMillions * gmvPerSalaryYellow * 1_000_000; // Required GMV for break-even
      item.gmvToSalaryRatio = salaryInMillions > 0 ? item.totalGMV / (salaryInMillions * 1_000_000) : 0;

      // Determine status based on actual GMV vs required GMV
      if (item.totalGMV > salaryInMillions * gmvPerSalaryGreen * 1_000_000) {
        item.salaryStatus = 'green'; // Exceeds requirement (超过要求)
      } else if (item.totalGMV >= item.requiredGMV) {
        item.salaryStatus = 'yellow'; // Meets requirement / Break-even (达标/盈亏平衡)
      } else {
        item.salaryStatus = 'red'; // Below requirement / Warning (低于要求/警告)
      }
    });

    return Object.values(dataMap).sort((a, b) => b.totalGMV - a.totalGMV);
  }, [monthlyReports, personnel, kpiGreenThreshold, kpiYellowThreshold, gmvPerSalaryGreen, gmvPerSalaryYellow]);


  const getStatusColor = (status: 'green' | 'yellow' | 'red') => {
    switch (status) {
      case 'green':
        return 'bg-green-100 text-green-800 border-green-300';
      case 'yellow':
        return 'bg-yellow-100 text-yellow-800 border-yellow-300';
      case 'red':
        return 'bg-red-100 text-red-800 border-red-300';
    }
  };

  const getStatusIcon = (status: 'green' | 'yellow' | 'red') => {
    switch (status) {
      case 'green':
        return '✓';
      case 'yellow':
        return '⚠';
      case 'red':
        return '✗';
    }
  };

  // Check if user is logged in
  const currentUser = localStorage.getItem('currentUser');
  if (!currentUser) {
    window.location.hash = '#/login';
    return null;
  }

  if (isLoading) {
    return (
      <div className="p-6 bg-gray-50 min-h-screen flex items-center justify-center">
        <div className="text-gray-500">Đang tải dữ liệu... (正在加载数据...)</div>
      </div>
    );
  }

  return (
    <div className="p-6 bg-gray-50 min-h-screen w-screen font-sans space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <h2 className="text-2xl font-bold text-gray-800 uppercase">Báo Cáo Doanh Số / Lương (营收/工资报告)</h2>
        <div className="flex gap-2 items-center">
          <label className="text-sm font-medium text-gray-700">Tháng: (月份:)</label>
          <input
            type="month"
            className="border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:border-brand-navy bg-white shadow-sm"
            value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)}
          />
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded shadow-sm border-l-4 border-blue-500">
          <p className="text-xs text-gray-500 uppercase font-bold">Tổng GMV (总GMV)</p>
          <p className="text-xl font-bold text-blue-600 mt-1">
            {formatCurrency(salaryData.reduce((sum, item) => sum + item.totalGMV, 0))}
          </p>
        </div>
        <div className="bg-white p-4 rounded shadow-sm border-l-4 border-red-500">
          <p className="text-xs text-gray-500 uppercase font-bold">Tổng Chi Phí QC (总广告费)</p>
          <p className="text-xl font-bold text-red-600 mt-1">
            {formatCurrency(salaryData.reduce((sum, item) => sum + item.totalAdCost, 0))}
          </p>
        </div>
        <div className="bg-white p-4 rounded shadow-sm border-l-4 border-green-500">
          <p className="text-xs text-gray-500 uppercase font-bold">Tổng Lợi Nhuận (总利润)</p>
          <p className="text-xl font-bold text-green-600 mt-1">
            {formatCurrency(salaryData.reduce((sum, item) => sum + item.profit, 0))}
          </p>
        </div>
        <div className="bg-white p-4 rounded shadow-sm border-l-4 border-purple-500">
          <p className="text-xs text-gray-500 uppercase font-bold">Số Nhân Viên (员工人数)</p>
          <p className="text-xl font-bold text-purple-600 mt-1">{salaryData.length}</p>
        </div>
      </div>

      {/* Legend with Editable Thresholds */}
      <div className="bg-white p-4 rounded shadow-sm border border-gray-200">
        <h3 className="text-sm font-bold text-gray-800 mb-3">Chú thích màu sắc: (颜色说明:)</h3>

        {/* Threshold Controls */}
        <div className="mb-4 p-3 bg-gray-50 rounded border border-gray-200">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* KPI Thresholds */}
            <div className="space-y-2">
              <p className="text-xs font-bold text-gray-600 uppercase">Ngưỡng KPI (KPI阈值):</p>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600 w-24">Xanh (绿色) ≥</label>
                <input
                  type="number"
                  className="border border-gray-300 rounded px-2 py-1 text-sm w-20 focus:outline-none focus:border-brand-navy"
                  value={kpiGreenThreshold}
                  onChange={(e) => setKpiGreenThreshold(Number(e.target.value))}
                  min="0"
                  max="200"
                />
                <span className="text-xs text-gray-600">%</span>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600 w-24">Vàng (黄色) ≥</label>
                <input
                  type="number"
                  className="border border-gray-300 rounded px-2 py-1 text-sm w-20 focus:outline-none focus:border-brand-navy"
                  value={kpiYellowThreshold}
                  onChange={(e) => setKpiYellowThreshold(Number(e.target.value))}
                  min="0"
                  max="200"
                />
                <span className="text-xs text-gray-600">%</span>
              </div>
            </div>

            {/* Salary GMV Ratio Thresholds */}
            <div className="space-y-2">
              <p className="text-xs font-bold text-gray-600 uppercase">Tỷ lệ GMV/Lương (GMV/工资比率):</p>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600 w-32">Xanh (绿色) &gt;</label>
                <input
                  type="number"
                  className="border border-gray-300 rounded px-2 py-1 text-sm w-20 focus:outline-none focus:border-brand-navy"
                  value={gmvPerSalaryGreen}
                  onChange={(e) => setGmvPerSalaryGreen(Number(e.target.value))}
                  min="1"
                  max="100"
                  step="0.5"
                />
                <span className="text-xs text-gray-600">triệu GMV / 1tr lương</span>
              </div>
              <div className="flex items-center gap-2">
                <label className="text-xs text-gray-600 w-32">Vàng (黄色) ≥</label>
                <input
                  type="number"
                  className="border border-gray-300 rounded px-2 py-1 text-sm w-20 focus:outline-none focus:border-brand-navy"
                  value={gmvPerSalaryYellow}
                  onChange={(e) => setGmvPerSalaryYellow(Number(e.target.value))}
                  min="1"
                  max="100"
                  step="0.5"
                />
                <span className="text-xs text-gray-600">triệu GMV / 1tr lương</span>
              </div>
            </div>
          </div>
        </div>

        {/* Color Legend */}
        <div className="flex flex-wrap gap-4">
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 rounded bg-green-100 border-2 border-green-300"></div>
            <span className="text-sm text-gray-700"><span>Xanh: Tốt (绿色: 良好)</span> - KPI ≥ {kpiGreenThreshold}% | Lương: GMV &gt; {gmvPerSalaryGreen}tr/1tr lương</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 rounded bg-yellow-100 border-2 border-yellow-300"></div>
            <span className="text-sm text-gray-700"><span>Vàng: Hòa vốn (黄色: 盈亏平衡)</span> - KPI ≥ {kpiYellowThreshold}% | Lương: GMV ≥ {gmvPerSalaryYellow}tr/1tr lương</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="w-4 h-4 rounded bg-red-100 border-2 border-red-300"></div>
            <span className="text-sm text-gray-700"><span>Đỏ: Báo động (红色: 警告)</span> - KPI &lt; {kpiYellowThreshold}% | Lương: GMV &lt; {gmvPerSalaryYellow}tr/1tr lương</span>
          </div>
        </div>
      </div>

      {/* Salary Report Table */}
      <div className="bg-white rounded shadow-sm border border-gray-200 overflow-hidden">
        <div className="p-4 border-b border-gray-200 bg-gray-50">
          <h3 className="text-lg font-bold text-gray-800">Chi Tiết Doanh Số / Lương (营收/工资详情)</h3>
          {(() => {
            const all = salaryData.map(perfOf);
            const ok = all.filter(p => p.passed === true).length;
            const fail = all.filter(p => p.passed === false).length;
            const pending = all.filter(p => p.passed === null).length;
            return (
              <div className="flex flex-wrap gap-4 mt-2 text-sm">
                <span><span>Đạt (达标)</span>: <b className="text-green-700">{ok}</b></span>
                <span><span>Không đạt (未达标)</span>: <b className="text-red-700">{fail}</b></span>
                <span><span>Chưa chấm (未评分)</span>: <b className="text-gray-600">{pending}</b></span>
                <span className="text-gray-500">Đạt = bậc A hoặc B · Lương = 80% cứng + 20% × hệ số bậc (达标 = A或B级 · 工资 = 80%固定 + 20%×绩效系数)</span>
              </div>
            );
          })()}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-brand-navy text-white border-b">
              <tr>
                <th className="px-4 py-3 text-left">Nhân viên (员工)</th>
                <th className="px-4 py-3 text-left">Phòng ban (部门)</th>
                <th className="px-4 py-3 text-right">Lương cứng (固定工资)</th>
                <th className="px-4 py-3 text-right">Mục tiêu KPI (KPI目标)</th>
                <th className="px-4 py-3 text-right">Tổng GMV (总GMV)</th>
                <th className="px-4 py-3 text-right">Chi phí QC (广告费)</th>
                <th className="px-4 py-3 text-right">Lợi nhuận (利润)</th>
                <th className="px-4 py-3 text-right">ROI (投资回报率)</th>
                <th className="px-4 py-3 text-center">Đạt KPI (KPI达成率)</th>
                <th className="px-4 py-3 text-center">Trạng thái KPI (KPI状态)</th>
                <th className="px-4 py-3 text-center">Trạng thái Lương (工资状态)</th>
                <th className="px-4 py-3 text-center">Số báo cáo (报告数)</th>
                <th className="px-4 py-3 text-center whitespace-nowrap">Điểm hiệu suất (绩效得分)</th>
                <th className="px-4 py-3 text-center whitespace-nowrap">Hiệu suất % (绩效%)</th>
                <th className="px-4 py-3 text-center whitespace-nowrap">Bậc · Hệ số (评级·系数)</th>
                <th className="px-4 py-3 text-center whitespace-nowrap">Kết quả (结果)</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Lương hiệu suất 20% (绩效工资)</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Hoa hồng GMV (佣金)</th>
                <th className="px-4 py-3 text-right whitespace-nowrap">Thực nhận (实发)</th>
                {isAdmin() && <th className="px-4 py-3 text-center whitespace-nowrap">Chấm điểm (评分)</th>}
              </tr>
            </thead>
            <tbody>
              {salaryData.length === 0 ? (
                <tr>
                  <td colSpan={21} className="px-4 py-8 text-center text-gray-400">
                    Chưa có dữ liệu cho tháng này (本月暂无数据)
                  </td>
                </tr>
              ) : (
                salaryData.map((item) => {
                  const perf = perfOf(item);
                  return (
                  <tr key={item.person.id || item.person.fullName} className="border-b hover:bg-gray-50">
                    <td className="px-4 py-3 font-bold text-gray-800">
                      {item.person.fullName}
                      {item.person.role === 'admin' && (
                        <span className="ml-2 bg-purple-100 text-purple-800 text-xs px-1.5 rounded border border-purple-200">Admin</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-1 rounded text-xs font-medium border ${item.person.department === 'Live' ? 'bg-red-50 text-red-700 border-red-200' :
                        item.person.department === 'Media' ? 'bg-blue-50 text-blue-700 border-blue-200' :
                          'bg-gray-50 text-gray-600 border-gray-200'
                        }`}>
                        {item.person.department || '-'}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-medium">{formatCurrency(item.baseSalary)}</td>
                    <td className="px-4 py-3 text-right font-medium">{formatCurrency(item.kpiTarget)}</td>
                    <td className="px-4 py-3 text-right font-bold text-blue-600">{formatCurrency(item.totalGMV)}</td>
                    <td className="px-4 py-3 text-right font-bold text-red-600">{formatCurrency(item.totalAdCost)}</td>
                    <td className="px-4 py-3 text-right font-bold text-green-600">{formatCurrency(item.profit)}</td>
                    <td className="px-4 py-3 text-right">
                      <span className={`px-2 py-1 rounded text-xs font-bold border ${getStatusColor(item.salaryStatus)}`}>
                        {item.roi.toFixed(2)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center font-medium">
                      {item.kpiAchievement.toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`inline-flex items-center justify-center w-8 h-8 rounded-full font-bold border-2 ${getStatusColor(item.kpiStatus)}`}>
                        {getStatusIcon(item.kpiStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center">
                      <span className={`inline-flex items-center justify-center w-8 h-8 rounded-full font-bold border-2 ${getStatusColor(item.salaryStatus)}`}>
                        {getStatusIcon(item.salaryStatus)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-center font-medium">{item.reportCount}</td>
                    <td className="px-4 py-3 text-center whitespace-nowrap" title={perf.role === 'host' ? `GMV ${hostGmvPoints(item.kpiAchievement)}/5 · Video ${perf.videos}/${HOST_VIDEO_TARGET} → ${hostVideoPoints(perf.videos)}/5` : ROLE_INFO[perf.role].vi}>
                      {perf.score !== null ? (
                        <span className="font-semibold">{perf.score}/{perf.scale}</span>
                      ) : perf.role === 'host' ? (
                        <span className="text-gray-500">{`${perf.autoPoints}/10 tự động (自动 ${perf.autoPoints}/10)`}</span>
                      ) : (
                        <span className="text-gray-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-center font-medium">{perf.pct !== null ? `${perf.pct.toFixed(0)}%` : '—'}</td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      {perf.grade ? (
                        <span className="font-semibold">
                          {perf.grade} <span className="font-normal text-gray-500">· {perf.coef}</span>
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-4 py-3 text-center whitespace-nowrap">
                      {perf.passed === null ? (
                        <span className="px-2 py-1 rounded text-xs border bg-gray-50 text-gray-500 border-gray-200">Chưa chấm (未评分)</span>
                      ) : perf.passed ? (
                        <span className="px-2 py-1 rounded text-xs font-semibold border bg-green-50 text-green-700 border-green-200">Đạt (达标)</span>
                      ) : (
                        <span className="px-2 py-1 rounded text-xs font-semibold border bg-red-50 text-red-700 border-red-200">Không đạt (未达标)</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">{perf.perfPay !== null ? formatCurrency(perf.perfPay) : '—'}</td>
                    <td className="px-4 py-3 text-right whitespace-nowrap" title={perf.role === 'host' ? `${(hostCommissionRate(item.kpiAchievement) * 100).toFixed(1)}% × GMV` : ''}>
                      {perf.commission ? formatCurrency(perf.commission) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap font-semibold">
                      {perf.takeHome !== null ? formatCurrency(perf.takeHome) : <span className="text-gray-400 font-normal">{formatCurrency(item.baseSalary * FIXED_SHARE)} + ?</span>}
                    </td>
                    {isAdmin() && (
                      <td className="px-4 py-3 text-center">
                        <button onClick={() => openScoring(item.person)} className="text-xs px-2 py-1 rounded border border-brand-navy text-brand-navy hover:bg-blue-50">
                          {perf.passed === null ? 'Chấm điểm (评分)' : 'Sửa điểm (修改)'}
                        </button>
                      </td>
                    )}
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Scoring dialog (admin) */}
      {scoring && (() => {
        const item = salaryData.find(x => (x.person.id || x.person.fullName) === (scoring.person.id || scoring.person.fullName));
        const role = roleOf(scoring.person);
        const d = scoring.draft;
        const setD = (patch: Partial<PerformanceReview>) => setScoring(sc => (sc ? { ...sc, draft: { ...sc.draft, ...patch } } : sc));
        const live = item
          ? evaluate({ person: scoring.person, baseSalary: item.baseSalary, kpiPct: item.kpiAchievement, gmv: item.totalGMV, videos: videoCount(scoring.person.fullName), review: d })
          : null;
        const numInput = (value: any, onChange: (v: number | undefined) => void, max: number) => (
          <input
            type="number"
            min={0}
            max={max}
            step={0.5}
            value={value ?? ''}
            onChange={e => onChange(e.target.value === '' ? undefined : Math.min(max, Math.max(0, Number(e.target.value))))}
            className="w-24 border rounded px-2 py-1.5 text-right"
          />
        );
        return (
          <div className="fixed inset-0 bg-black/30 z-[60] flex items-start justify-center p-4 overflow-y-auto" onClick={() => setScoring(null)}>
            <div className="bg-white rounded-lg w-full max-w-lg p-6 my-8 space-y-4 shadow-xl" onClick={e => e.stopPropagation()}>
              <div>
                <h3 className="text-lg font-semibold text-gray-900">Chấm điểm hiệu suất (绩效评分)</h3>
                <p className="text-sm text-gray-500 mt-1">
                  <span>{scoring.person.fullName}</span> · <span>{`${ROLE_INFO[role].vi} (${ROLE_INFO[role].zh})`}</span> · <span>{selectedMonth}</span>
                </p>
              </div>

              {role === 'host' && item && (
                <div className="rounded border border-gray-200 p-3 text-sm space-y-1 bg-gray-50">
                  <p className="font-medium text-gray-700">Tự động từ số liệu (系统自动)</p>
                  <div className="flex justify-between"><span>{`GMV đạt ${item.kpiAchievement.toFixed(1)}% mục tiêu (GMV达成率 ${item.kpiAchievement.toFixed(1)}%)`}</span><b>{hostGmvPoints(item.kpiAchievement)}/5</b></div>
                  <div className="flex justify-between"><span>{`Video đã quay ${videoCount(scoring.person.fullName)}/${HOST_VIDEO_TARGET} (视频数量 ${videoCount(scoring.person.fullName)}/${HOST_VIDEO_TARGET})`}</span><b>{hostVideoPoints(videoCount(scoring.person.fullName))}/5</b></div>
                </div>
              )}

              {role === 'host' ? (
                <div className="space-y-2 text-sm">
                  <p className="font-medium text-gray-700">Quản lý chấm (管理者评分)</p>
                  {HOST_MANAGER_ITEMS.map(it => (
                    <div key={it.key} className="flex items-center justify-between gap-3">
                      <span>{`${it.vi} · tối đa ${it.max} (${it.zh} · 满分 ${it.max})`}</span>
                      {numInput(d[it.key], v => setD({ [it.key]: v } as any), it.max)}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span>{`Điểm theo bảng ${ROLE_INFO[role].vi}, thang 0–100 (${ROLE_INFO[role].zh} 0–100)`}</span>
                  {numInput(d.score, v => setD({ score: v }), 100)}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 text-sm">
                <label className="flex items-center justify-between gap-2">
                  <span>Điểm bị trừ (处罚扣分)</span>
                  {numInput(d.deduction, v => setD({ deduction: v }), ROLE_INFO[role].scale)}
                </label>
                <label className="flex items-center justify-between gap-2">
                  <span>Điểm thưởng (奖励加分)</span>
                  {numInput(d.bonus, v => setD({ bonus: v }), ROLE_INFO[role].scale)}
                </label>
              </div>
              <textarea
                rows={2}
                value={d.note || ''}
                onChange={e => setD({ note: e.target.value })}
                placeholder="Ghi chú đánh giá (考核情况)"
                className="w-full border rounded px-3 py-2 text-sm"
              />

              {live && (
                <div className="rounded border border-blue-200 bg-blue-50 p-3 text-sm grid grid-cols-2 gap-y-1">
                  <span>Tổng điểm (综合得分)</span>
                  <b className="text-right">{live.score !== null ? `${live.score}/${live.scale}` : '—'}</b>
                  <span>Bậc · Hệ số (评级·系数)</span>
                  <b className="text-right">{live.grade ? `${live.grade} · ${live.coef}` : '—'}</b>
                  <span>Kết quả (结果)</span>
                  <b className={`text-right ${live.passed ? 'text-green-700' : live.passed === false ? 'text-red-700' : ''}`}>
                    {live.passed === null ? '—' : live.passed ? 'Đạt (达标)' : 'Không đạt (未达标)'}
                  </b>
                  <span>Lương hiệu suất (绩效工资)</span>
                  <b className="text-right">{live.perfPay !== null ? formatCurrency(live.perfPay) : '—'}</b>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button onClick={() => setScoring(null)} className="px-4 py-2 text-sm border rounded">Hủy (取消)</button>
                <button onClick={saveScoring} disabled={savingReview} className="px-5 py-2 text-sm bg-brand-navy text-white rounded disabled:opacity-50">
                  {savingReview ? 'Đang lưu... (保存中...)' : 'Lưu điểm (保存)'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
};

