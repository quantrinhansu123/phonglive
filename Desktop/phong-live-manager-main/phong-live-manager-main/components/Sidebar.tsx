import React, { useState, useMemo, useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { APP_NAME, Lang, pick, setLang, splitLabel, useLang } from '../utils/i18n';
import { ReportType } from '../types';
import { getCurrentUserRole, canAccessMenu, isAdmin, getCurrentUserDepartment, loadMenuPermissions } from '../utils/permissionUtils';

import { MENU_ITEMS, useMenuAccess } from '../utils/menuAccess';

export const Sidebar: React.FC = () => {
  const lang = useLang();
  const T = (vi: string, zh: string) => pick(lang, vi, zh);

  useEffect(() => {
    document.title = APP_NAME[lang];
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'vi';
  }, [lang]);

  const access = useMenuAccess();

  // Only the menus this person may open (admin: all).
  const visibleMenuItems = useMemo(
    () => (access.loaded ? MENU_ITEMS.filter(item => access.can(item.id)) : []),
    [access.loaded, access.version]
  );

  return (
    <aside className="w-64 bg-white border-r border-gray-200 h-screen flex flex-col fixed left-0 top-0 z-50">
      <div className="h-14 flex items-center justify-center bg-[#1d6ae5] px-4">
        <h1 className="text-white font-semibold text-[15px] uppercase tracking-[0.12em] leading-tight">
          {APP_NAME[lang]}
        </h1>
      </div>
      <div className="px-4 py-3 border-b border-gray-100">
        <div className="grid grid-cols-2 rounded-md border border-gray-200 overflow-hidden text-xs">
          {(['vi', 'zh'] as Lang[]).map(l => (
            <button
              key={l}
              onClick={() => setLang(l)}
              className={`py-1.5 font-medium transition-colors ${
                lang === l ? 'bg-[#1d6ae5] text-white' : 'bg-white text-gray-600 hover:bg-gray-50'
              }`}
            >
              {l === 'vi' ? 'Tiếng Việt' : '中文'}
            </button>
          ))}
        </div>
      </div>
      <nav className="flex-1 overflow-y-auto py-4">
        {visibleMenuItems.length === 0 ? (
          <div className="px-6 py-8 text-center">
            <p className="text-sm text-gray-500 mb-2">{T('Không có menu nào được cấp quyền', '暂无可访问的菜单')}</p>
            <p className="text-xs text-gray-400">
              {T('Vui lòng liên hệ Admin để được cấp quyền truy cập', '请联系管理员开通访问权限')}
            </p>
          </div>
        ) : (
          <ul className="space-y-1">
            {visibleMenuItems.map((item) => (
            <li key={item.id}>
              <NavLink
                to={item.path}
                className={({ isActive }) =>
                  `flex items-center px-6 py-3 text-sm font-medium transition-colors ${isActive
                    ? 'bg-blue-50 text-[#1d6ae5] border-r-4 border-[#1d6ae5]'
                    : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900'
                  }`
                }
              >
                <span>{splitLabel(item.label, lang)}</span>
              </NavLink>
            </li>
          ))}
          </ul>
        )}
      </nav>
      <div className="p-4 border-t border-gray-200 bg-gray-50">
        <div className="mb-2">
          <p className="text-xs text-gray-500 font-bold uppercase">{T('Người dùng', '用户')}</p>
          <p className="text-sm font-medium text-gray-800 truncate">{localStorage.getItem('currentUser') || 'Unknown'}</p>
        </div>
        <button
          onClick={() => {
            localStorage.removeItem('currentUser');
            localStorage.removeItem('currentUserId');
            localStorage.removeItem('currentUserRole');
            localStorage.removeItem('currentUserDepartment');
            localStorage.removeItem('currentUserPosition');
            localStorage.removeItem('currentUserMenus');
            window.location.reload();
          }}
          className="w-full text-xs text-[#1d6ae5] hover:text-[#1d6ae5] font-medium py-1 text-left"
        >
          {T('Đăng xuất', '退出登录')}
        </button>
        <div className="text-xs text-gray-400 text-center mt-2 pt-2 border-t border-gray-200">
          © {new Date().getFullYear()} {APP_NAME[lang]}
        </div>
      </div>
    </aside>
  );
};