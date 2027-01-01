import { useEffect, useState, useMemo } from 'react';
import { Outlet, Navigate, useLocation } from 'react-router-dom';
import { studentAreaAccess, useAuth } from '../../modules/identity-access/public';
import { RegulationFirstLoginGate, regulationCheckApplies } from '../../modules/regulation/public';
import { rememberReturnPath } from '../../platform/browser/return-path';
import AppLayout, { type NavSection } from '../../shared/ui/AppLayout';
import { DashboardIcon, IdCardIcon, SettingsIcon, ExamIcon, GradingIcon, QrIcon, RegulationIcon } from '../../shared/ui/Icons';

const viewTitles: Record<string, string> = {
  '/dashboard': 'Trang chủ',
  '/': 'Trang chủ',
  '/verify-cccd': 'Xác thực CCCD',
  '/admin': 'Quản trị',
  '/student/learn': 'Học trực tuyến',
  '/student/attendance': 'Điểm danh',
  '/student/regulation': 'Quy chế đào tạo',
};

export default function Layout() {
  const { user, studentSession, loading, signOut } = useAuth();
  const location = useLocation();
  const [isSidebarOpen, setSidebarOpen] = useState(false);
  const isAdmin = user?.role === 'admin';

  const navSections: NavSection[] = useMemo(() => {
    // Nếu là Admin, ẩn các mục STUDENT (trừ Học trực tuyến — chế độ xem trước) và để họ dùng khu Quản trị riêng.
    if (isAdmin) {
      return [
        {
          id: 'home',
          title: 'Trang chủ',
          items: [{ to: '/dashboard', label: 'Tổng quan', icon: DashboardIcon }],
        },
        {
          id: 'preview',
          title: 'XEM TRƯỚC',
          items: [{ to: '/student/learn', label: 'Học trực tuyến', icon: ExamIcon }],
        },
      ];
    }

    const sections: NavSection[] = [
      {
        id: 'home',
        title: 'Trang chủ',
        items: [{ to: '/dashboard', label: 'Tổng quan', icon: DashboardIcon }],
      },
      {
        id: 'student',
        title: 'Học viên',
        items: [
          { to: '/student/attendance', label: 'Điểm danh', icon: QrIcon },
          { to: '/student/learn', label: 'Học trực tuyến', icon: DashboardIcon },
          { to: '/student/exams', label: 'Bài thi', icon: ExamIcon },
          { to: '/student/results', label: 'Kết quả', icon: GradingIcon },
          { to: '/verify-cccd', label: 'Xác thực CCCD', icon: IdCardIcon },
          { to: '/student/regulation', label: 'Quy chế đào tạo', icon: RegulationIcon },
        ],
      },
    ];
    // Chỉ Admin có nhóm ADMIN, chuẩn bị sẵn để sau này map với app quản lý.
    if (isAdmin) {
      sections.push({
        id: 'admin',
        title: 'Quản trị',
        items: [{ to: '/admin', label: 'Quản trị', icon: SettingsIcon }],
      });
    }
    return sections;
  }, [isAdmin]);

  const title = useMemo(() => {
    const path = location.pathname;
    if (path.startsWith('/admin')) return 'Quản trị';
    return viewTitles[path] ?? 'HPTTS Learn & Exam';
  }, [location.pathname]);

  const access = studentAreaAccess({ loading, user, studentSession });
  // Link of an attendance QR opened while signed out: straight to the login, then back to the page.
  const scannedWhileSignedOut = access.kind === 'redirect' && location.pathname === '/student/attendance';
  useEffect(() => { if (scannedWhileSignedOut) rememberReturnPath('/student/attendance'); }, [scannedWhileSignedOut]);
  if (access.kind === 'loading') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50">
        <p className="text-slate-500">Đang tải...</p>
      </div>
    );
  }
  if (access.kind === 'redirect') return <Navigate to={scannedWhileSignedOut ? '/login' : access.to} replace />;

  const displayEmail =
    user?.email ?? studentSession?.student_code ?? studentSession?.student_id ?? 'Thí sinh';
  const displayRole =
    isAdmin
      ? 'Admin'
      : user?.role === 'teacher'
      ? 'Giáo viên'
      : 'Thí sinh';

  return (
    <AppLayout
      navSections={navSections}
      title={title}
      userEmail={displayEmail}
      userRole={displayRole}
      onLogout={() => signOut()}
      isSidebarOpen={isSidebarOpen}
      setSidebarOpen={setSidebarOpen}
    >
      <RegulationFirstLoginGate enabled={!isAdmin && regulationCheckApplies(location.pathname, user?.student_id)}>
        <Outlet />
      </RegulationFirstLoginGate>
    </AppLayout>
  );
}
