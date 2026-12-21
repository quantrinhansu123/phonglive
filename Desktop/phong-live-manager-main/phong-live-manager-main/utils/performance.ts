// Performance rules taken from "提成_绩效_人事组织架构_final.xlsm" (HR performance & commission file).
//
// Salary = 80% fixed salary + 20% performance pay (底薪 80% 固定工资 / 20% 绩效工资)
// Performance pay = 20% × base salary × coefficient of the grade
//   Grade on a 100-point sheet: A 95–100 (1.0) · B 80–94 (0.8) · C 60–79 (0.6) · D ≤ 59 (0.4)
//   Host sheet (主播绩效) is out of 20:  A 18–20 · B 14–17 · C 10–13 · D < 10
// Host sheet items:
//   1. GMV actual / target: 60–69% → 2 · 70–79% → 3 · 80–89% → 4 · ≥ 90% → 5
//   2. Videos filmed: 50 videos → 5
//   3–5. Manager-scored: attitude 6 · product knowledge 2 · communication 1 · cooperation 1 (total 10)
//   Deductions for violations (−1 … −5 each)
// Host personal GMV commission (直播佣金): ≥ 90% of target → 0.5% · ≥ 100% → 1% · ≥ 120% → 1.2% of GMV
// "Đạt" (passed) = grade A or B.

import { Personnel } from '../types';

export type Grade = 'A' | 'B' | 'C' | 'D';
export const GRADE_COEF: Record<Grade, number> = { A: 1, B: 0.8, C: 0.6, D: 0.4 };
export const FIXED_SHARE = 0.8;
export const PERF_SHARE = 0.2;
export const HOST_VIDEO_TARGET = 50;

export type PerfRole = 'host' | 'tro_live' | 'bd' | 'media_leader' | 'editor' | 'content' | 'cskh' | 'other';

export const ROLE_INFO: Record<PerfRole, { vi: string; zh: string; scale: number }> = {
  host: { vi: 'Host live (thang 20)', zh: '主播绩效（20分制）', scale: 20 },
  tro_live: { vi: 'Trợ live', zh: '中控绩效', scale: 100 },
  bd: { vi: 'Team BD', zh: 'BD绩效', scale: 100 },
  media_leader: { vi: 'Media Leader', zh: 'MEDIA LEADER 绩效', scale: 100 },
  editor: { vi: 'Editor (dựng video)', zh: '剪辑绩效', scale: 100 },
  content: { vi: 'Content (biên kịch)', zh: '编辑绩效', scale: 100 },
  cskh: { vi: 'CSKH', zh: '客服绩效', scale: 100 },
  other: { vi: 'Khác', zh: '其他', scale: 100 },
};

export const roleOf = (p: Personnel): PerfRole => {
  const s = `${p.position || ''} ${p.department || ''}`.toUpperCase();
  if (/TRỢ LIVE|TRO LIVE|中控/.test(s)) return 'tro_live';
  if (/HOST|主播/.test(s)) return 'host';
  if (/MEDIA LEADER|视频组长/.test(s)) return 'media_leader';
  if (/EDITOR|剪辑/.test(s)) return 'editor';
  if (/CONTENT|编辑/.test(s)) return 'content';
  if (/CSKH|客服/.test(s)) return 'cskh';
  if (/\bBD\b|KOL|KOC/.test(s)) return 'bd';
  return 'other';
};

export const gradeOf = (score: number, scale: number): Grade => {
  if (scale === 20) return score >= 18 ? 'A' : score >= 14 ? 'B' : score >= 10 ? 'C' : 'D';
  return score >= 95 ? 'A' : score >= 80 ? 'B' : score >= 60 ? 'C' : 'D';
};

export const hostGmvPoints = (kpiPct: number) =>
  kpiPct >= 90 ? 5 : kpiPct >= 80 ? 4 : kpiPct >= 70 ? 3 : kpiPct >= 60 ? 2 : 0;

// 50 videos → 5 points; fewer videos earn a proportional share (rounded down to 0.5).
export const hostVideoPoints = (videos: number) =>
  Math.min(5, Math.floor((videos / HOST_VIDEO_TARGET) * 5 * 2) / 2);

export const hostCommissionRate = (kpiPct: number) =>
  kpiPct >= 120 ? 0.012 : kpiPct >= 100 ? 0.01 : kpiPct >= 90 ? 0.005 : 0;

// Manager scores saved per person per month
export interface PerformanceReview {
  month: string; // YYYY-MM
  personId: string;
  // host: manager-scored items
  attitude?: number; // 0–6
  product?: number; // 0–2
  communication?: number; // 0–1
  cooperation?: number; // 0–1
  // other roles: score on the 100-point sheet
  score?: number;
  deduction?: number; // points removed for violations (positive number)
  bonus?: number; // extra points
  note?: string;
  reviewer?: string;
  updatedAt?: string;
}

export const HOST_MANAGER_ITEMS: { key: 'attitude' | 'product' | 'communication' | 'cooperation'; vi: string; zh: string; max: number }[] = [
  { key: 'attitude', vi: 'Tác phong', zh: '态度', max: 6 },
  { key: 'product', vi: 'Kiến thức sản phẩm', zh: '产品知识', max: 2 },
  { key: 'communication', vi: 'Giao tiếp & tương tác', zh: '话术和互动技巧', max: 1 },
  { key: 'cooperation', vi: 'Phối hợp công việc', zh: '工作配合能力', max: 1 },
];

export interface PerfResult {
  role: PerfRole;
  scale: number;
  autoPoints: number; // host only
  managerPoints: number | null; // null = not reviewed yet
  score: number | null; // final score on the sheet's scale
  pct: number | null; // score as % of the scale
  grade: Grade | null;
  coef: number | null;
  passed: boolean | null;
  perfPay: number | null;
  commission: number;
  takeHome: number | null; // 80% fixed + performance pay + commission
}

export const evaluate = (args: {
  person: Personnel;
  baseSalary: number;
  kpiPct: number;
  gmv: number;
  videos: number;
  review?: PerformanceReview;
}): PerfResult => {
  const { person, baseSalary, kpiPct, gmv, videos, review } = args;
  const role = roleOf(person);
  const scale = ROLE_INFO[role].scale;
  let autoPoints = 0;
  let managerPoints: number | null = null;
  let commission = 0;

  if (role === 'host') {
    autoPoints = hostGmvPoints(kpiPct) + hostVideoPoints(videos);
    commission = gmv * hostCommissionRate(kpiPct);
    if (review && HOST_MANAGER_ITEMS.some(i => review[i.key] !== undefined && review[i.key] !== null)) {
      managerPoints = HOST_MANAGER_ITEMS.reduce((s, i) => s + Math.min(i.max, Math.max(0, Number(review[i.key]) || 0)), 0);
    }
  } else if (review && review.score !== undefined && review.score !== null && `${review.score}` !== '') {
    managerPoints = Math.max(0, Number(review.score) || 0);
  }

  if (managerPoints === null) {
    return { role, scale, autoPoints, managerPoints, score: null, pct: null, grade: null, coef: null, passed: null, perfPay: null, commission, takeHome: null };
  }
  const raw = autoPoints + managerPoints - (Number(review?.deduction) || 0) + (Number(review?.bonus) || 0);
  const score = Math.max(0, Math.min(scale, raw));
  const grade = gradeOf(score, scale);
  const coef = GRADE_COEF[grade];
  const perfPay = baseSalary * PERF_SHARE * coef;
  return {
    role,
    scale,
    autoPoints,
    managerPoints,
    score,
    pct: (score / scale) * 100,
    grade,
    coef,
    passed: grade === 'A' || grade === 'B',
    perfPay,
    commission,
    takeHome: baseSalary * FIXED_SHARE + perfPay + commission,
  };
};
