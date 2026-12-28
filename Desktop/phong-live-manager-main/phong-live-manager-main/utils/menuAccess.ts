import { useEffect, useState } from 'react';
import { fetchPersonnel } from '../services/dataService';
import { ReportType } from '../types';
import { canAccessMenu, getCurrentUserDepartment, getCurrentUserRole, isAdmin, loadMenuPermissions } from './permissionUtils';

// One list of menu items for the sidebar, the route guard, Personnel and Menu Permissions.
export const MENU_ITEMS: { id: string; label: string; path: string; adminOnly?: boolean }[] = [
  { id: ReportType.DASHBOARD, label: 'Dashboard (仪表板)', path: '/' },
  { id: 'monthly_summary', label: 'Tổng kết tháng (月度汇总)', path: '/tong-ket-thang' },
  { id: ReportType.LIVE_ADS, label: 'Quản lý Live (直播管理)', path: '/live-reports' },
  { id: 'live_report_detail', label: 'Chi tiết Báo Cáo Live (直播报告详情)', path: '/live-report-detail' },
  { id: ReportType.VIDEO_PARAM, label: 'Quản lý Video & KPI (视频和KPI管理)', path: '/video-report' },
  { id: ReportType.STORE_MGR, label: 'Quản lý Cửa Hàng (店铺管理)', path: '/stores' },
  { id: 'store_overview', label: 'Tổng Quan Cửa Hàng (店铺总览)', path: '/store-overview' },
  { id: ReportType.PERSONNEL, label: 'Nhân sự (人事)', path: '/personnel' },
  { id: ReportType.CPQC, label: 'CPQC (成本管理)', path: '/cpqc' },
  { id: 'products', label: 'Sản phẩm & Giá vốn (商品与成本)', path: '/products' },
  { id: 'bd_kol', label: 'Team BD – KOL/KOC (BD达人合作)', path: '/bd-kol' },
  { id: 'profit_loss', label: 'Lãi lỗ (损益)', path: '/lai-lo', adminOnly: true },
  { id: 'ad_costs', label: 'Chi phí quảng cáo (广告费)', path: '/chi-phi-quang-cao' },
  { id: 'koc_revenue', label: 'Đối soát doanh thu KOC (达人销售额对账)', path: '/doi-soat-koc' },
  { id: 'wholesale', label: 'Báo cáo sỉ (批发报告)', path: '/bao-cao-si' },
  { id: ReportType.SALARY_REPORT, label: 'Báo Cáo Lương (工资报告)', path: '/salary-report' },
  { id: 'menu_permissions', label: 'Phân Quyền Menu (菜单权限)', path: '/menu-permissions', adminOnly: true },
];

// Pages reached only from inside another page (not in the menu) follow their parent's permission.
const EXTRA_PATHS: Record<string, string> = {};

export const menuIdForPath = (path: string): string | undefined =>
  MENU_ITEMS.find(m => m.path === path)?.id || EXTRA_PATHS[path];

const KEY = 'currentUserMenus';

/** The menus chosen for this person in Personnel (empty = use department rules). */
export const getPersonalMenus = (): string[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
export const setPersonalMenus = (ids: string[] | undefined) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(ids || []));
  } catch {
    /* ignore */
  }
};

/**
 * Can the signed-in user open this menu?
 * - Admin: everything.
 * - Person with menus ticked in Personnel: exactly those menus.
 * - Otherwise: the role / department rules from "Phân quyền menu".
 */
export const canSeeMenu = (menuId: string): boolean => {
  if (isAdmin()) return true;
  const item = MENU_ITEMS.find(m => m.id === menuId);
  if (item?.adminOnly) return false;
  const personal = getPersonalMenus();
  if (personal.length) return personal.includes(menuId);
  return canAccessMenu(menuId, getCurrentUserRole(), getCurrentUserDepartment());
};

/** Loads the latest permissions (menu rules + this person's ticked menus) and re-renders when ready. */
export const useMenuAccess = () => {
  const [version, setVersion] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    const userId = (() => {
      try {
        return localStorage.getItem('currentUserId') || '';
      } catch {
        return '';
      }
    })();
    Promise.all([
      loadMenuPermissions().catch(() => undefined),
      userId
        ? fetchPersonnel()
            .then(list => {
              const me = list.find(p => p.id === userId);
              if (me) setPersonalMenus(me.visibleMenuIds);
            })
            .catch(() => undefined)
        : Promise.resolve(),
    ]).finally(() => {
      if (alive) {
        setLoaded(true);
        setVersion(v => v + 1);
      }
    });
    const bump = () => setVersion(v => v + 1);
    window.addEventListener('menuPermissionsUpdated', bump);
    window.addEventListener('storage', bump);
    return () => {
      alive = false;
      window.removeEventListener('menuPermissionsUpdated', bump);
      window.removeEventListener('storage', bump);
    };
  }, []);

  return { loaded, version, can: canSeeMenu };
};
