import React, { useEffect, useState } from 'react';
import { AlertTriangle, KeyRound, Plus, RefreshCw, Shield, UserCheck, UserX, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatDateDDMMYYYY, formatDateTimeIST } from '../lib/format';

interface UserRow {
  id: string;
  employee_id: string;
  employee_name: string;
  username: string;
  email: string;
  mobile_number: string | null;
  department_id: string | null;
  department_name: string | null;
  designation_id: string | null;
  designation_name: string | null;
  role_id: string;
  role_code: string;
  role_name: string;
  account_status: string;
  password_change_required: number;
  account_expiry_date: string | null;
  last_login_at: string | null;
  created_by_name: string | null;
}

export function UserManagementView() {
  const { masters, hasPermission, notify } = useAuth();
  const [tab, setTab] = useState<'users' | 'roles' | 'logins'>('users');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [rolesData, setRolesData] = useState<{
    roles: Array<{ id: string; code: string; name: string; description: string }>;
    permissions: Array<{ id: string; module: string; action: string }>;
    rolePermissions: Array<{ role_id: string; permission_id: string }>;
  }>({ roles: [], permissions: [], rolePermissions: [] });
  const [loginHistory, setLoginHistory] = useState<Array<Record<string, unknown>>>([]);

  const [showAddUser, setShowAddUser] = useState(false);
  const [showAddRole, setShowAddRole] = useState(false);
  const [savingPerms, setSavingPerms] = useState(false);
  const [roleForm, setRoleForm] = useState({ code: '', name: '', description: '' });
  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [resetForm, setResetForm] = useState({ new_password: '', confirm_password: '', password_change_required: true });
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [rolePermSet, setRolePermSet] = useState<Set<string>>(new Set());

  const [userForm, setUserForm] = useState({
    employee_id: '',
    employee_name: '',
    username: '',
    email: '',
    mobile_number: '',
    department_id: '',
    designation_id: '',
    role_id: '',
    initial_password: '',
    confirm_password: '',
    account_status: 'Active',
    password_change_required: true,
    account_expiry_date: '',
  });

  async function loadAll(preferredRoleId?: string) {
    setLoading(true);
    setLoadError(null);
    try {
      const [uRes, rRes, lRes] = await Promise.allSettled([
        apiRequest<{ users: UserRow[] }>('/api/users'),
        apiRequest<typeof rolesData>('/api/users/roles'),
        apiRequest<{ history: Array<Record<string, unknown>> }>('/api/users/login-history'),
      ]);

      const errs: string[] = [];
      if (uRes.status === 'fulfilled') setUsers(uRes.value.users);
      else errs.push(uRes.reason instanceof Error ? uRes.reason.message : 'Failed to load users');

      if (rRes.status === 'fulfilled') {
        setRolesData(rRes.value);
        const activeRoleId = preferredRoleId || selectedRoleId || rRes.value.roles[0]?.id || '';
        if (activeRoleId && rRes.value.roles.some((r) => r.id === activeRoleId)) {
          setSelectedRoleId(activeRoleId);
          setRolePermSet(
            new Set(rRes.value.rolePermissions.filter((rp) => rp.role_id === activeRoleId).map((rp) => rp.permission_id))
          );
        }
      } else {
        errs.push(rRes.reason instanceof Error ? rRes.reason.message : 'Failed to load roles');
      }

      if (lRes.status === 'fulfilled') setLoginHistory(lRes.value.history);

      if (errs.length > 0) {
        setLoadError(errs[0]);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  function selectRole(roleId: string) {
    setSelectedRoleId(roleId);
    setRolePermSet(
      new Set(rolesData.rolePermissions.filter((rp) => rp.role_id === roleId).map((rp) => rp.permission_id))
    );
  }

  function openNewUser() {
    setUserForm({
      employee_id: `HLGRH-${String(users.length + 201)}`,
      employee_name: '',
      username: '',
      email: '',
      mobile_number: '',
      department_id: masters.departments?.[0]?.id || '',
      designation_id: masters.designations?.[0]?.id || '',
      role_id: rolesData.roles.find((r) => r.code === 'DEPT_USER')?.id || rolesData.roles[0]?.id || '',
      initial_password: '',
      confirm_password: '',
      account_status: 'Active',
      password_change_required: true,
      account_expiry_date: '',
    });
    setShowAddUser(true);
  }

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      await apiRequest('/api/users', { method: 'POST', body: JSON.stringify(userForm) });
      notify('success', `User ${userForm.username} created.`);
      setShowAddUser(false);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create user');
    }
  }

  async function toggleUserStatus(u: UserRow) {
    const next = u.account_status === 'Active' ? 'Inactive' : 'Active';
    try {
      await apiRequest(`/api/users/${u.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ account_status: next }),
      });
      notify('success', `${u.employee_name} set to ${next}.`);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Status change failed');
    }
  }

  async function handleRoleChange(userId: string, roleId: string) {
    try {
      await apiRequest(`/api/users/${userId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role_id: roleId }),
      });
      notify('success', 'User role updated.');
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Role update failed');
    }
  }

  async function handleResetPassword(e: React.FormEvent) {
    e.preventDefault();
    if (!resetTarget) return;
    try {
      await apiRequest(`/api/users/${resetTarget.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify(resetForm),
      });
      notify('success', `Password reset for ${resetTarget.username}.`);
      setResetTarget(null);
      await loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Password reset failed');
    }
  }

  async function handleSaveRolePerms() {
    if (!selectedRoleId) {
      notify('error', 'No role selected. Please reload or create a role first.');
      return;
    }
    setSavingPerms(true);
    try {
      await apiRequest(`/api/users/roles/${selectedRoleId}/permissions`, {
        method: 'PUT',
        body: JSON.stringify({ permissionIds: Array.from(rolePermSet) }),
      });
      notify('success', 'Role permissions updated.');
      await loadAll(selectedRoleId);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save permissions');
    } finally {
      setSavingPerms(false);
    }
  }

  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await apiRequest<{ id: string; name: string }>('/api/users/roles', {
        method: 'POST',
        body: JSON.stringify(roleForm),
      });
      notify('success', `Role "${created.name}" created.`);
      setShowAddRole(false);
      setRoleForm({ code: '', name: '', description: '' });
      await loadAll(created.id);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create role');
    }
  }

  const modulesList = Array.from(new Set(rolesData.permissions.map((p) => p.module)));
  const actionsList = Array.from(new Set(rolesData.permissions.map((p) => p.action)));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">User Management &amp; Access Governance</h2>
          <p className="text-xs text-slate-500">
            13 hospital roles, server-hashed credentials, password reset controls, and module-level permission matrix.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {[
              ['users', `Users (${users.length})`],
              ['roles', 'Roles & Permissions'],
              ['logins', 'Login History'],
            ].map(([k, l]) => (
              <button
                key={k}
                onClick={() => setTab(k as typeof tab)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                  tab === k ? 'bg-white text-[#0F2342] shadow-sm' : 'text-slate-600'
                }`}
              >
                {l}
              </button>
            ))}
          </div>
          {hasPermission('users', 'create') && (
            <button
              onClick={openNewUser}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-[#0D9488] hover:bg-[#0F766E] rounded-lg inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" /> Add New User
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-3 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 text-red-600" />
            <span>
              <strong>Unable to load User Governance data:</strong> {loadError}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="px-3 py-1.5 bg-white border border-red-200 rounded-md font-semibold text-red-700 hover:bg-red-100 inline-flex items-center gap-1.5 shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      )}

      {tab === 'users' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Employee ID · User</th>
                <th className="py-2.5 px-4">Email &amp; Mobile</th>
                <th className="py-2.5 px-4">Department · Designation</th>
                <th className="py-2.5 px-4">Assigned Role</th>
                <th className="py-2.5 px-4">Last Login (IST)</th>
                <th className="py-2.5 px-4">Status</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4">
                    <div className="font-semibold text-[#0F2342]">{u.employee_name}</div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {u.employee_id} · @{u.username}
                    </div>
                  </td>
                  <td className="py-2.5 px-4">
                    <div>{u.email}</div>
                    <div className="text-[11px] font-mono text-slate-400">{u.mobile_number || '—'}</div>
                  </td>
                  <td className="py-2.5 px-4">
                    <div>{u.department_name || '—'}</div>
                    <div className="text-[11px] text-slate-400">{u.designation_name || '—'}</div>
                  </td>
                  <td className="py-2.5 px-4">
                    {hasPermission('users', 'edit') ? (
                      <select
                        value={u.role_id}
                        onChange={(e) => handleRoleChange(u.id, e.target.value)}
                        className="px-2 py-1 border border-slate-200 rounded bg-white text-xs"
                      >
                        {rolesData.roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      u.role_name
                    )}
                  </td>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500">
                    {formatDateTimeIST(u.last_login_at)}
                  </td>
                  <td className="py-2.5 px-4">
                    <span className={`font-semibold ${u.account_status === 'Active' ? 'text-[#16A34A]' : 'text-slate-400'}`}>
                      {u.account_status}
                    </span>
                    {u.account_expiry_date && (
                      <div className="text-[10px] text-slate-400">Exp: {formatDateDDMMYYYY(u.account_expiry_date)}</div>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap space-x-1">
                    {hasPermission('users', 'edit') && (
                      <>
                        <button
                          onClick={() => {
                            setResetTarget(u);
                            setResetForm({ new_password: '', confirm_password: '', password_change_required: true });
                          }}
                          className="p-1.5 text-slate-500 hover:text-[#0F2342]"
                          title="Reset Password"
                        >
                          <KeyRound className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => toggleUserStatus(u)}
                          className="p-1.5 text-slate-500 hover:text-[#0D9488]"
                          title={u.account_status === 'Active' ? 'Deactivate User' : 'Activate User'}
                        >
                          {u.account_status === 'Active' ? (
                            <UserX className="w-4 h-4 text-amber-600" />
                          ) : (
                            <UserCheck className="w-4 h-4 text-[#16A34A]" />
                          )}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {tab === 'roles' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Shield className="w-4 h-4 text-[#0D9488]" />
              <select
                value={selectedRoleId}
                onChange={(e) => selectRole(e.target.value)}
                disabled={rolesData.roles.length === 0}
                className="px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg bg-white min-w-[220px]"
              >
                {rolesData.roles.length === 0 ? (
                  <option value="">{loading ? 'Loading roles...' : 'No roles loaded'}</option>
                ) : (
                  rolesData.roles.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))
                )}
              </select>
            </div>
            {hasPermission('users', 'configure') && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddRole(true)}
                  className="px-3.5 py-2 text-xs font-semibold border border-[#0F2342] text-[#0F2342] hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
                >
                  <Plus className="w-3.5 h-3.5" /> Add New Role
                </button>
                <button
                  type="button"
                  disabled={!selectedRoleId || savingPerms}
                  onClick={handleSaveRolePerms}
                  className="px-4 py-2 text-xs font-semibold bg-[#0D9488] hover:bg-[#0F766E] text-white rounded-lg disabled:opacity-50"
                >
                  {savingPerms ? 'Saving...' : 'Save Permission Matrix'}
                </button>
              </div>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-2 px-3">Module</th>
                  {actionsList.map((act) => (
                    <th key={act} className="py-2 px-2 text-center capitalize">
                      {act}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {modulesList.map((mod) => (
                  <tr key={mod}>
                    <td className="py-2 px-3 font-semibold text-[#0F2342] capitalize">{mod.replace('_', ' ')}</td>
                    {actionsList.map((act) => {
                      const perm = rolesData.permissions.find((p) => p.module === mod && p.action === act);
                      if (!perm) return <td key={act} className="py-2 px-2 text-center text-slate-300">—</td>;
                      const checked = rolePermSet.has(perm.id);
                      return (
                        <td key={act} className="py-2 px-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const next = new Set(rolePermSet);
                              if (e.target.checked) next.add(perm.id);
                              else next.delete(perm.id);
                              setRolePermSet(next);
                            }}
                          />
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'logins' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Timestamp (IST)</th>
                <th className="py-2.5 px-4">Username</th>
                <th className="py-2.5 px-4">Employee</th>
                <th className="py-2.5 px-4">Result</th>
                <th className="py-2.5 px-4">IP Address</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loginHistory.map((lh) => (
                <tr key={String(lh.id)}>
                  <td className="py-2.5 px-4 font-mono tabular-nums">{formatDateTimeIST(String(lh.created_at))}</td>
                  <td className="py-2.5 px-4 font-mono">{String(lh.username)}</td>
                  <td className="py-2.5 px-4">{String(lh.employee_name || '—')}</td>
                  <td className={`py-2.5 px-4 font-semibold ${lh.status === 'Success' ? 'text-[#16A34A]' : 'text-[#DC2626]'}`}>
                    {String(lh.status)}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500">{String(lh.ip_address || '—')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ADD NEW USER MODAL (§4.2) */}
      {showAddUser && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 my-8 max-h-[90vh] overflow-y-auto">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-lg font-bold text-[#0F2342]">Add New Hospital User</h3>
              <button onClick={() => setShowAddUser(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateUser} className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Employee ID *</label>
                  <input
                    required
                    value={userForm.employee_id}
                    onChange={(e) => setUserForm({ ...userForm, employee_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Employee Name *</label>
                  <input
                    required
                    value={userForm.employee_name}
                    onChange={(e) => setUserForm({ ...userForm, employee_name: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Username *</label>
                  <input
                    required
                    value={userForm.username}
                    onChange={(e) => setUserForm({ ...userForm, username: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Email Address *</label>
                  <input
                    type="email"
                    required
                    value={userForm.email}
                    onChange={(e) => setUserForm({ ...userForm, email: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Mobile Number *</label>
                  <input
                    required
                    value={userForm.mobile_number}
                    onChange={(e) => setUserForm({ ...userForm, mobile_number: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department *</label>
                  <select
                    required
                    value={userForm.department_id}
                    onChange={(e) => setUserForm({ ...userForm, department_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {(masters.departments || []).map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Designation</label>
                  <select
                    value={userForm.designation_id}
                    onChange={(e) => setUserForm({ ...userForm, designation_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select Designation</option>
                    {(masters.designations || []).map((des) => (
                      <option key={des.id} value={des.id}>
                        {des.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">User Role *</label>
                  <select
                    required
                    value={userForm.role_id}
                    onChange={(e) => setUserForm({ ...userForm, role_id: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {rolesData.roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Initial Password *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={userForm.initial_password}
                    onChange={(e) => setUserForm({ ...userForm, initial_password: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Confirm Password *</label>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={userForm.confirm_password}
                    onChange={(e) => setUserForm({ ...userForm, confirm_password: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Account Status</label>
                  <select
                    value={userForm.account_status}
                    onChange={(e) => setUserForm({ ...userForm, account_status: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Active">Active</option>
                    <option value="Inactive">Inactive</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Account Expiry Date (Optional)</label>
                  <input
                    type="date"
                    value={userForm.account_expiry_date}
                    onChange={(e) => setUserForm({ ...userForm, account_expiry_date: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={userForm.password_change_required}
                  onChange={(e) => setUserForm({ ...userForm, password_change_required: e.target.checked })}
                />
                <span>Force user to change initial password at first login</span>
              </label>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button type="button" onClick={() => setShowAddUser(false)} className="px-4 py-2 border rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Create User Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* RESET PASSWORD MODAL */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <h3 className="text-base font-bold text-[#0F2342] mb-1">Reset User Password</h3>
            <p className="text-xs text-slate-500 mb-4">
              Target: <strong>{resetTarget.employee_name}</strong> (@{resetTarget.username})
            </p>
            <form onSubmit={handleResetPassword} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">New Password *</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={resetForm.new_password}
                  onChange={(e) => setResetForm({ ...resetForm, new_password: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Confirm Password *</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={resetForm.confirm_password}
                  onChange={(e) => setResetForm({ ...resetForm, confirm_password: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <label className="inline-flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={resetForm.password_change_required}
                  onChange={(e) => setResetForm({ ...resetForm, password_change_required: e.target.checked })}
                />
                <span>Require password change on next login</span>
              </label>
              <div className="flex justify-end gap-2 pt-3">
                <button type="button" onClick={() => setResetTarget(null)} className="px-4 py-2 border rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0F2342] text-white font-semibold rounded-lg">
                  Reset Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD NEW ROLE MODAL */}
      {showAddRole && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6">
            <div className="flex justify-between items-center mb-4">
              <h3 className="text-base font-bold text-[#0F2342]">Create Custom Hospital Role</h3>
              <button type="button" onClick={() => setShowAddRole(false)}>
                <X className="w-5 h-5 text-slate-400" />
              </button>
            </div>
            <form onSubmit={handleCreateRole} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Role Code *</label>
                <input
                  required
                  placeholder="e.g. OT_INCHARGE"
                  value={roleForm.code}
                  onChange={(e) => setRoleForm({ ...roleForm, code: e.target.value.toUpperCase() })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Role Name *</label>
                <input
                  required
                  placeholder="e.g. Operation Theatre In-Charge"
                  value={roleForm.name}
                  onChange={(e) => setRoleForm({ ...roleForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  placeholder="Scope of responsibility inside hospital..."
                  value={roleForm.description}
                  onChange={(e) => setRoleForm({ ...roleForm, description: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button type="button" onClick={() => setShowAddRole(false)} className="px-4 py-2 border rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0D9488] text-white font-semibold rounded-lg">
                  Create Role
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
