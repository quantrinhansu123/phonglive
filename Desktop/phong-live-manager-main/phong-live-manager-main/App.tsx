import React from 'react';
import { HashRouter as Router, Routes, Route, Navigate, Outlet, Link, useLocation } from 'react-router-dom';
import { MENU_ITEMS, menuIdForPath, useMenuAccess } from './utils/menuAccess';
import { Sidebar } from './components/Sidebar';
import { LiveSessionReport } from './pages/LiveSessionReport';
import { VideoParameterReport } from './pages/VideoParameterReport';
import { Personnel } from './pages/Personnel';
import { StoreManager } from './pages/StoreManager';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { CPQC } from './pages/CPQC';
import { SalaryReport } from './pages/SalaryReport';
import { StoreOverviewPage } from './pages/StoreOverview';
import { LiveReportDetail } from './pages/LiveReportDetail';
import { MenuPermissions } from './pages/MenuPermissions';
import { Products } from './pages/Products';
import { BDKol } from './pages/BDKol';
import { Wholesale } from './pages/Wholesale';
import { KocRevenue } from './pages/KocRevenue';
import { AdCosts } from './pages/AdCosts';
import { ProfitLoss } from './pages/ProfitLoss';
import { MonthlySummary } from './pages/MonthlySummary';
import { AutoTranslate } from './components/AutoTranslate';

const NoAccess: React.FC<{ firstPath?: string }> = ({ firstPath }) => (
  <div className="p-10">
    <div className="max-w-md bg-white border border-slate-200 rounded-lg p-6">
      <h2 className="text-lg font-semibold text-slate-900">Không có quyền xem (无访问权限)</h2>
      <p className="text-sm text-slate-600 mt-2">
        Bạn chưa được cấp quyền xem mục này. Vui lòng liên hệ Admin. (您尚未获得此栏目的访问权限，请联系管理员。)
      </p>
      {firstPath && (
        <Link to={firstPath} className="inline-block mt-4 text-sm text-[#1d6ae5] hover:underline">
          Về mục được phép xem (返回可访问栏目)
        </Link>
      )}
    </div>
  </div>
);

const ProtectedLayout: React.FC = () => {
  const user = localStorage.getItem('currentUser');
  const location = useLocation();
  const access = useMenuAccess();
  const [menuOpen, setMenuOpen] = React.useState(false);
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Block pages the person has not been given, even when the address is typed directly.
  const menuId = menuIdForPath(location.pathname);
  const firstAllowed = MENU_ITEMS.find(m => access.can(m.id))?.path;
  let content: React.ReactNode = <Outlet />;
  if (access.loaded && menuId && !access.can(menuId)) {
    content =
      location.pathname === '/' && firstAllowed && firstAllowed !== '/' ? (
        <Navigate to={firstAllowed} replace />
      ) : (
        <NoAccess firstPath={firstAllowed !== location.pathname ? firstAllowed : undefined} />
      );
  } else if (!access.loaded) {
    content = null;
  }

  return (
    <div className="flex bg-gray-50 min-h-screen">
      <Sidebar open={menuOpen} onClose={() => setMenuOpen(false)} />
      <div className="flex-1 lg:ml-64 min-w-0 flex flex-col">
        <header className="lg:hidden sticky top-0 z-30 h-12 bg-[#1d6ae5] text-white flex items-center px-2 shadow-sm">
          <button onClick={() => setMenuOpen(true)} className="p-2 rounded hover:bg-white/10" aria-label="Menu">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
          </button>
          <span className="ml-1 font-semibold tracking-[0.1em] uppercase text-sm">KIMEX</span>
        </header>
        <main className="flex-1 min-w-0">{content}</main>
      </div>
    </div>
  );
};

const App: React.FC = () => {
  return (
    <Router>
      <AutoTranslate />
      <Routes>
        <Route path="/login" element={<Login />} />

        <Route element={<ProtectedLayout />}>
          <Route path="/" element={<Dashboard />} />
          <Route path="/live-reports" element={<LiveSessionReport />} />
          <Route path="/live-report-detail" element={<LiveReportDetail />} />
          <Route path="/video-report" element={<VideoParameterReport />} />
          <Route path="/stores" element={<StoreManager />} />
          <Route path="/store-overview" element={<StoreOverviewPage />} />
          <Route path="/personnel" element={<Personnel />} />
          <Route path="/cpqc" element={<CPQC />} />
          <Route path="/menu-permissions" element={<MenuPermissions />} />
          <Route path="/products" element={<Products />} />
          <Route path="/bd-kol" element={<BDKol />} />
          <Route path="/bao-cao-si" element={<Wholesale />} />
          <Route path="/doi-soat-koc" element={<KocRevenue />} />
          <Route path="/chi-phi-quang-cao" element={<AdCosts />} />
          <Route path="/lai-lo" element={<ProfitLoss />} />
          <Route path="/tong-ket-thang" element={<MonthlySummary />} />
          <Route path="/salary-report" element={<SalaryReport />} />
        </Route>
      </Routes>
    </Router>
  );
};

export default App;