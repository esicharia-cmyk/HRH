import { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Bell,
  BookOpen,
  Building2,
  CheckSquare,
  ClipboardCheck,
  Database,
  FileBarChart2,
  History,
  KeyRound,
  Languages,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  PackageX,
  RotateCcw,
  Search,
  Settings,
  ShieldCheck,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { AuthScreen, ChangePasswordModal } from './components/AuthScreen';
import { DashboardView } from './modules/DashboardView';
import { NonReturnableDashboardView } from './modules/NonReturnableDashboardView';
import { AssetRegistryView } from './modules/AssetRegistryView';
import { MasterManagementView } from './modules/MasterManagementView';
import { GatePassesView } from './modules/GatePassesView';
import { ApprovalsView, SecurityGateView } from './modules/ApprovalsAndSecurityView';
import { RepairsView, TransfersView } from './modules/RepairsAndTransfersView';
import { UserManagementView } from './modules/UserManagementView';
import { ReportsView } from './modules/ReportsView';
import { AuditTrailView, NotificationsView, SystemSettingsView } from './modules/AuditNotificationsSettingsView';
import { LiveTranslateView } from './modules/LiveTranslateView';
import { UserManualView } from './modules/UserManualView';
import { formatDateDDMMYYYY, todayISTInputDate } from './lib/format';

const HOSPITAL_LOGO = '/assets/aistudio/images__1__8fb03729.jfif';

function WorkspaceShell() {
  const { user, settings, unreadNotifications, toasts, dismissToast, logout, hasPermission } = useAuth();
  const [activeTab, setActiveTab] = useState('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [globalSearch, setGlobalSearch] = useState('');

  const navItems = useMemo(
    () => [
      { id: 'dashboard', label: 'Returnable Items Dashboard', icon: LayoutDashboard, perm: ['dashboard', 'view'] },
      { id: 'non_returnable', label: 'Non-Returnable Items Dashboard', icon: PackageX, perm: ['dashboard', 'view'] },
      { id: 'assets', label: 'Asset Management', icon: Package, perm: ['assets', 'view'] },
      { id: 'inward', label: 'Inward Gate Pass', icon: ArrowDownLeft, perm: ['inward', 'view'] },
      { id: 'outward', label: 'Outward Gate Pass', icon: ArrowUpRight, perm: ['outward', 'view'] },
      { id: 'returns', label: 'Asset Return Tracker', icon: RotateCcw, perm: ['returns', 'view'] },
      { id: 'repairs', label: 'Repair Management', icon: Wrench, perm: ['repairs', 'view'] },
      { id: 'transfers', label: 'Asset Transfer', icon: ArrowLeftRight, perm: ['transfers', 'view'] },
      { id: 'approvals', label: 'Approval Management', icon: CheckSquare, perm: ['approvals', 'view'] },
      { id: 'security_gate', label: 'Security Gate', icon: ShieldCheck, perm: ['security_gate', 'view'] },
      { id: 'vendors', label: 'Vendor Management', icon: Building2, perm: ['vendors', 'view'] },
      { id: 'masters', label: 'Master Management', icon: Database, perm: ['masters', 'view'] },
      { id: 'users', label: 'User Management', icon: Users, perm: ['users', 'view'] },
      { id: 'reports', label: 'Reports', icon: FileBarChart2, perm: ['reports', 'view'] },
      { id: 'audit_trail', label: 'Audit Trail', icon: History, perm: ['audit_trail', 'view'] },
      { id: 'live_translate', label: 'Live Translation', icon: Languages, perm: null },
      { id: 'notifications', label: 'Notifications', icon: Bell, perm: null },
      { id: 'settings', label: 'System Settings', icon: Settings, perm: ['settings', 'view'] },
    ],
    []
  );

  const visibleNav = navItems.filter((n) => !n.perm || hasPermission(n.perm[0], n.perm[1]));

  if (!user) {
    return <AuthScreen />;
  }

  function handleGlobalSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = globalSearch.trim().toLowerCase();
    if (!q) return;
    if (q.startsWith('out/')) setActiveTab('outward');
    else if (q.startsWith('in/')) setActiveTab('inward');
    else if (q.startsWith('trf/')) setActiveTab('transfers');
    else if (q.startsWith('rep/')) setActiveTab('repairs');
    else setActiveTab('assets');
  }

  return (
    <div className="min-h-screen flex bg-[#F4F6F9] text-[#0F2342]">
      {/* Forced Password Change Gate */}
      {user.password_change_required && <ChangePasswordModal forced />}
      {showChangePassword && <ChangePasswordModal onClose={() => setShowChangePassword(false)} />}

      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden" onClick={() => setSidebarOpen(false)} />
      )}

      {/* Left Navy Sidebar */}
      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-[256px] shrink-0 bg-[#0F2342] text-white flex flex-col transition-transform duration-200 no-print ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="px-4 py-4 border-b border-white/10 flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <img src={HOSPITAL_LOGO} alt="Haria L G Rotary Hospital Logo" className="w-10 h-9 rounded-md bg-white object-contain p-0.5 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold tracking-tight text-white truncate">
                {settings.app_name || 'HAM-GPMS'}
              </div>
              <div className="text-[11px] text-[#5EEAD4] truncate">
                {settings.hospital_name || 'Haria L G Rotary Hospital'}
              </div>
            </div>
          </div>
          <button onClick={() => setSidebarOpen(false)} className="lg:hidden text-slate-300">
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-0.5">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setActiveTab(item.id);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active ? 'bg-[#0D9488] text-white font-semibold' : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'notifications' && unreadNotifications > 0 && (
                  <span className="font-mono text-[11px] font-bold text-[#5EEAD4]">{unreadNotifications}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="px-2.5 py-2 border-t border-white/10">
          <button
            type="button"
            onClick={() => {
              setActiveTab('user_manual');
              setSidebarOpen(false);
            }}
            className={`w-full flex items-center justify-between px-3 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap ${
              activeTab === 'user_manual'
                ? 'bg-[#0D9488] text-white font-semibold'
                : 'sidebar-manual-blink font-semibold'
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <BookOpen className="w-4 h-4 shrink-0" />
              <span className="truncate">End-User Manual</span>
            </span>
            <span
              className={`text-[10px] font-semibold tracking-wide shrink-0 ${
                activeTab === 'user_manual' ? 'text-white/90' : 'text-[#5EEAD4] sidebar-manual-blink-inner'
              }`}
            >
              EN · हिं
            </span>
          </button>
        </div>

        <div className="p-3 border-t border-white/10 text-[11px] text-slate-400">
          <div className="font-medium text-slate-200 truncate">{user.employee_name}</div>
          <div className="truncate">{user.role_name}</div>
          <div className="mt-1 font-mono text-slate-400">FY {settings.financial_year || '2026-27'} · IST</div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Navigation Bar */}
        <header className="bg-white border-b border-slate-200 px-4 lg:px-6 h-14 flex items-center justify-between gap-4 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-1.5 text-slate-600 hover:text-[#0F2342]"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 whitespace-nowrap">
              <img
                src={HOSPITAL_LOGO}
                alt="Haria L G Rotary Hospital"
                className="w-8 h-7 rounded border border-slate-200 bg-white object-contain p-0.5 shrink-0"
              />
              <span className="hidden sm:inline font-bold text-[#0F2342]">
                {settings.hospital_name || 'Haria L G Rotary Hospital'}
              </span>
              <span className="hidden sm:inline" aria-hidden="true">·</span>
              <span className="hidden sm:inline font-mono tabular-nums">{formatDateDDMMYYYY(todayISTInputDate())}</span>
            </div>
          </div>

          {/* Global Search */}
          <form onSubmit={handleGlobalSearchSubmit} className="flex-1 max-w-md hidden md:block">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
              <input
                value={globalSearch}
                onChange={(e) => setGlobalSearch(e.target.value)}
                placeholder="Jump by Gate Pass (OUT/, IN/) or Asset Code..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-[#F4F6F9] border border-slate-200 rounded-lg focus:outline-none focus:border-[#0D9488] focus:bg-white"
              />
            </div>
          </form>

          {/* Right User & Utility Actions */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setActiveTab('notifications')}
              className="relative p-2 text-slate-600 hover:text-[#0F2342] rounded-lg hover:bg-slate-100"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifications > 0 && (
                <span className="absolute -top-0.5 -right-0.5 px-1 text-[10px] font-bold text-[#DC2626]">
                  {unreadNotifications}
                </span>
              )}
            </button>

            <button
              onClick={() => setShowChangePassword(true)}
              className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-[#0F2342] border border-slate-200 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
              title="Change Password"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Password</span>
            </button>

            <div className="hidden md:block text-right px-2">
              <div className="text-xs font-semibold text-[#0F2342] whitespace-nowrap">{user.employee_name}</div>
              <div className="text-[11px] text-slate-500 whitespace-nowrap">{user.role_name}</div>
            </div>

            <button
              onClick={logout}
              className="px-3 py-1.5 text-xs font-semibold text-[#DC2626] border border-red-200 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </header>

        {/* Active Module Viewport */}
        <main className="flex-1 p-4 lg:p-6 overflow-x-hidden">
          {activeTab === 'dashboard' && <DashboardView onNavigate={setActiveTab} />}
          {activeTab === 'non_returnable' && <NonReturnableDashboardView onNavigate={setActiveTab} />}
          {activeTab === 'assets' && <AssetRegistryView />}
          {activeTab === 'inward' && <GatePassesView mode="inward" />}
          {activeTab === 'outward' && <GatePassesView mode="outward" />}
          {activeTab === 'returns' && <GatePassesView mode="returns" />}
          {activeTab === 'repairs' && <RepairsView />}
          {activeTab === 'transfers' && <TransfersView />}
          {activeTab === 'approvals' && <ApprovalsView />}
          {activeTab === 'security_gate' && <SecurityGateView />}
          {activeTab === 'vendors' && <MasterManagementView initialMaster="vendors" />}
          {activeTab === 'masters' && <MasterManagementView initialMaster="departments" />}
          {activeTab === 'users' && <UserManagementView />}
          {activeTab === 'reports' && <ReportsView />}
          {activeTab === 'audit_trail' && <AuditTrailView />}
          {activeTab === 'live_translate' && <LiveTranslateView />}
          {activeTab === 'notifications' && <NotificationsView />}
          {activeTab === 'settings' && <SystemSettingsView />}
          {activeTab === 'user_manual' && <UserManualView onNavigate={setActiveTab} />}
        </main>
      </div>

      {/* Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-50 space-y-2 max-w-sm no-print">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`px-4 py-3 rounded-lg border text-xs font-medium shadow-md flex items-center justify-between gap-3 ${
              t.type === 'error'
                ? 'bg-red-50 border-red-200 text-red-800'
                : t.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-white border-slate-200 text-[#0F2342]'
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 shrink-0" />
              {t.text}
            </span>
            <button onClick={() => dismissToast(t.id)} className="text-slate-400 hover:text-slate-700">
              ×
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
