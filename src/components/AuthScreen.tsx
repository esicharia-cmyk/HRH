import React, { useEffect, useState } from 'react';
import { Lock, ShieldCheck, UserCheck, KeyRound, Eye, EyeOff, AlertTriangle, RefreshCw } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import type { UserProfile } from '../types/ham';

const HOSPITAL_LOGO = '/src/assets/images/hospital_logo_crest_1797498775450.jpg';

export function AuthScreen() {
  const { loginWithToken, notify } = useAuth();
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(true);
  const [supabaseConnected, setSupabaseConnected] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPass, setShowPass] = useState(false);

  // Login form
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // First-run Super Admin bootstrap form
  const [bootstrap, setBootstrap] = useState({
    employee_id: 'HLGRH-SA-001',
    employee_name: '',
    username: 'superadmin',
    email: '',
    mobile_number: '',
    password: '',
    confirm_password: '',
  });

  async function checkBootstrapStatus() {
    setLoadingStatus(true);
    setStatusError(null);
    try {
      const res = await apiRequest<{ initialized: boolean; supabaseConnected: boolean }>('/api/auth/bootstrap-status');
      setInitialized(res.initialized);
      setSupabaseConnected(res.supabaseConnected);
    } catch (err) {
      setStatusError(
        err instanceof Error
          ? err.message
          : 'Unable to reach HAM-GPMS backend API. Verify Vercel API routes and Supabase configuration.',
      );
    } finally {
      setLoadingStatus(false);
    }
  }

  useEffect(() => {
    void checkBootstrapStatus();
  }, []);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });
      await loginWithToken(res.token, res.user);
      notify('success', `Signed in as ${res.user.employee_name}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBootstrap(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify(bootstrap),
      });
      await loginWithToken(res.token, res.user);
      notify('success', 'Super Administrator account created and hospital masters initialized.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Initialization failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F4F6F9] flex flex-col lg:flex-row">
      {/* Left Institutional Panel */}
      <div className="lg:w-[44%] bg-[#0F2342] text-white p-8 lg:p-14 flex flex-col justify-between">
        <div>
          <div className="flex items-center gap-4 mb-10">
            <img
              src={HOSPITAL_LOGO}
              alt="Haria L G Rotary Hospital Crest"
              className="w-14 h-14 rounded-lg object-cover bg-white p-1"
            />
            <div>
              <p className="text-xs font-medium tracking-wider text-[#5EEAD4]">HARIA L G ROTARY HOSPITAL</p>
              <h1 className="text-xl font-bold tracking-tight text-white">HAM-GPMS Enterprise</h1>
            </div>
          </div>

          <h2 className="text-3xl font-bold leading-tight text-white mb-4 max-w-md">
            Hospital Asset &amp; Gate Pass Management System
          </h2>
          <p className="text-slate-300 text-sm leading-relaxed max-w-md mb-10">
            Complete institutional accountability for medical, biomedical, IT, laboratory, and infrastructure assets
            entering or leaving hospital premises.
          </p>

          <div className="space-y-4 border-t border-white/15 pt-8 text-sm text-slate-200">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-[#2DD4BF] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-white">Multi-Level Approval &amp; Security Gate Control</p>
                <p className="text-xs text-slate-300">
                  Zero physical outward dispatch without department, custodian, and security verification.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <UserCheck className="w-5 h-5 text-[#2DD4BF] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-white">Lot-by-Lot Partial Return Reconciliation</p>
                <p className="text-xs text-slate-300">
                  Server-enforced tracking of outward quantities against multiple partial inward deliveries.
                </p>
              </div>
            </div>
            <div className="flex items-start gap-3">
              <KeyRound className="w-5 h-5 text-[#2DD4BF] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-white">13-Role Access Governance &amp; Full Audit Trail</p>
                <p className="text-xs text-slate-300">
                  Dynamic masters, immutable audit history, and Asia/Kolkata operational timestamps.
                </p>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-white/10 text-xs text-slate-400 flex items-center justify-between">
          <span>GIDC Industrial Area, Vapi · Gujarat</span>
          <span>{supabaseConnected ? 'Supabase Connected' : 'Local Relational Store Active'}</span>
        </div>
      </div>

      {/* Right Authentication / First-Run Bootstrap Panel */}
      <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl p-8">
          {loadingStatus ? (
            <div className="py-12 text-center text-sm text-slate-500">Checking system initialization status...</div>
          ) : statusError ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 p-4 bg-amber-50 border border-amber-200 rounded-lg">
                <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-[#0F2342]">Backend / Database Configuration Required</p>
                  <p className="text-xs text-slate-700 mt-1 leading-relaxed">{statusError}</p>
                </div>
              </div>
              <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 space-y-1.5">
                <p className="font-semibold text-[#0F2342]">Deployment Checklist:</p>
                <p>1. Set <strong>SUPABASE_URL</strong>, <strong>SUPABASE_ANON_KEY</strong>, <strong>SUPABASE_SERVICE_ROLE_KEY</strong>, and <strong>SESSION_SECRET</strong> in Environment Variables.</p>
                <p>2. Run SQL migrations <strong>001_schema.sql</strong> through <strong>004_vercel_runtime.sql</strong> in Supabase SQL Editor.</p>
                <p>3. Redeploy or click Retry below once environment variables are active.</p>
              </div>
              <button
                type="button"
                onClick={() => void checkBootstrapStatus()}
                className="w-full py-2.5 px-4 bg-[#0F2342] hover:bg-[#19345E] text-white font-semibold text-sm rounded-lg transition-colors flex items-center justify-center gap-2"
              >
                <RefreshCw className="w-4 h-4" />
                Retry Connection
              </button>
            </div>
          ) : !initialized ? (
            <form onSubmit={handleBootstrap} className="space-y-4">
              <div className="mb-6">
                <p className="text-xs font-semibold text-[#0D9488]">FIRST-RUN SYSTEM INITIALIZATION</p>
                <h3 className="text-2xl font-bold text-[#0F2342] mt-1">Create Super Administrator</h3>
                <p className="text-xs text-slate-500 mt-1">
                  No administrator account exists yet. Register the primary Super Administrator to unlock HAM-GPMS and
                  seed hospital departments, workflows, and baseline masters.
                </p>
              </div>

              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium">
                  {error}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Employee ID</label>
                  <input
                    required
                    value={bootstrap.employee_id}
                    onChange={(e) => setBootstrap({ ...bootstrap, employee_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Username</label>
                  <input
                    required
                    value={bootstrap.username}
                    onChange={(e) => setBootstrap({ ...bootstrap, username: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Full Name</label>
                <input
                  required
                  placeholder="e.g. Dr. Arvind Sharma"
                  value={bootstrap.employee_name}
                  onChange={(e) => setBootstrap({ ...bootstrap, employee_name: e.target.value })}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Official Email</label>
                  <input
                    type="email"
                    required
                    placeholder="admin@rotaryhospital.org"
                    value={bootstrap.email}
                    onChange={(e) => setBootstrap({ ...bootstrap, email: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Mobile Number</label>
                  <input
                    required
                    placeholder="9825011100"
                    value={bootstrap.mobile_number}
                    onChange={(e) => setBootstrap({ ...bootstrap, mobile_number: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Initial Password</label>
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    minLength={8}
                    placeholder="Min. 8 characters"
                    value={bootstrap.password}
                    onChange={(e) => setBootstrap({ ...bootstrap, password: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm Password</label>
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    minLength={8}
                    placeholder="Repeat password"
                    value={bootstrap.confirm_password}
                    onChange={(e) => setBootstrap({ ...bootstrap, confirm_password: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={showPass} onChange={(e) => setShowPass(e.target.checked)} />
                Show password characters
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold text-sm rounded-lg transition-colors disabled:opacity-60"
              >
                {submitting ? 'Initializing System...' : 'Initialize HAM-GPMS & Sign In'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-5">
              <div>
                <p className="text-xs font-semibold text-[#0D9488]">AUTHORIZED HOSPITAL STAFF</p>
                <h3 className="text-2xl font-bold text-[#0F2342] mt-1">Sign in to HAM-GPMS</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Enter your hospital Employee ID, Username, or Official Email and password.
                </p>
              </div>

              {error && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 font-medium">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Username / Email / Employee ID
                </label>
                <input
                  required
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="e.g. superadmin or admin@rotaryhospital.org"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Password</label>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter password"
                    className="w-full px-3.5 py-2.5 pr-10 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass(!showPass)}
                    className="absolute right-3 top-2.5 text-slate-400 hover:text-slate-700"
                    aria-label="Toggle password visibility"
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 px-4 bg-[#0F2342] hover:bg-[#19345E] text-white font-semibold text-sm rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-60"
              >
                <Lock className="w-4 h-4" />
                {submitting ? 'Authenticating...' : 'Sign In'}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

export function ChangePasswordModal({
  forced = false,
  onClose,
}: {
  forced?: boolean;
  onClose?: () => void;
}) {
  const { user, refreshUser, notify, logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      await apiRequest('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
          confirm_password: confirmPassword,
        }),
      });
      await refreshUser();
      notify('success', 'Password changed successfully.');
      onClose?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update password');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
        <p className="text-xs font-semibold text-[#0D9488]">ACCOUNT SECURITY</p>
        <h3 className="text-lg font-bold text-[#0F2342] mt-1">
          {forced ? 'Password Change Required' : 'Change Password'}
        </h3>
        <p className="text-xs text-slate-500 mt-1 mb-4">
          {forced
            ? `Welcome ${user?.employee_name}. You must update your initial password before accessing hospital modules.`
            : 'Update your account password. Minimum 8 characters required.'}
        </p>

        {error && (
          <div className="mb-3 p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">{error}</div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Current Password</label>
            <input
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">New Password</label>
            <input
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Confirm New Password</label>
            <input
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0D9488]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-3">
            {forced ? (
              <button
                type="button"
                onClick={logout}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Sign Out
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-600 border border-slate-300 rounded-lg hover:bg-slate-50"
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg"
            >
              {saving ? 'Updating...' : 'Save New Password'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
