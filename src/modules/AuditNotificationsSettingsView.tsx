import React, { useEffect, useMemo, useState } from 'react';
import { Bell, CheckCheck, Save, Search } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatDateTimeIST } from '../lib/format';

export function AuditTrailView() {
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('');

  useEffect(() => {
    apiRequest<{ logs: Array<Record<string, unknown>> }>('/api/ops/audit-logs').then((r) => setLogs(r.logs));
  }, []);

  const modules = useMemo(() => Array.from(new Set(logs.map((l) => String(l.module)))), [logs]);
  const filtered = useMemo(() => {
    return logs.filter((l) => {
      if (moduleFilter && String(l.module) !== moduleFilter) return false;
      if (search.trim()) {
        const hay = `${l.username} ${l.action} ${l.module} ${l.record_id || ''} ${l.new_value || ''}`.toLowerCase();
        if (!hay.includes(search.toLowerCase())) return false;
      }
      return true;
    });
  }, [logs, moduleFilter, search]);

  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-xl font-bold text-[#0F2342]">Immutable System Audit Trail</h2>
        <p className="text-xs text-slate-500">
          Complete history of asset creations, gate pass movements, partial returns, approvals, user resets, and exports.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg">
        <div className="p-4 border-b border-slate-200 flex flex-wrap gap-3">
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search user, action, record ID..."
              className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-200 rounded-lg"
            />
          </div>
          <select
            value={moduleFilter}
            onChange={(e) => setModuleFilter(e.target.value)}
            className="px-3 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
          >
            <option value="">All Modules</option>
            {modules.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                <th className="py-2.5 px-4">Timestamp (IST)</th>
                <th className="py-2.5 px-4">Username</th>
                <th className="py-2.5 px-4">Module</th>
                <th className="py-2.5 px-4">Action</th>
                <th className="py-2.5 px-4">Record ID</th>
                <th className="py-2.5 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((l) => (
                <tr key={String(l.id)} className="hover:bg-slate-50">
                  <td className="py-2 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                    {formatDateTimeIST(String(l.created_at))}
                  </td>
                  <td className="py-2 px-4 font-mono">{String(l.username)}</td>
                  <td className="py-2 px-4 font-medium text-[#0F2342]">{String(l.module)}</td>
                  <td className="py-2 px-4 font-semibold text-[#0D9488]">{String(l.action)}</td>
                  <td className="py-2 px-4 font-mono text-[11px] text-slate-500">{String(l.record_id || '—')}</td>
                  <td className="py-2 px-4 font-mono text-[11px] text-slate-500 max-w-md truncate">
                    {String(l.new_value || l.previous_value || '—')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

export function NotificationsView() {
  const { refreshNotificationsCount, notify } = useAuth();
  const [items, setItems] = useState<Array<Record<string, unknown>>>([]);

  async function load() {
    const res = await apiRequest<{ notifications: Array<Record<string, unknown>> }>('/api/ops/notifications');
    setItems(res.notifications);
    await refreshNotificationsCount();
  }

  useEffect(() => {
    load();
  }, []);

  async function markRead(id: string) {
    await apiRequest(`/api/ops/notifications/${id}/read`, { method: 'PATCH' });
    await load();
  }

  async function markAllRead() {
    await apiRequest('/api/ops/notifications/read-all', { method: 'POST' });
    notify('success', 'All notifications marked as read.');
    await load();
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">Hospital Alerts &amp; Notifications</h2>
          <p className="text-xs text-slate-500">
            Pending approvals, partial return updates, overdue alerts, and gate dispatches.
          </p>
        </div>
        <button
          onClick={markAllRead}
          className="px-3.5 py-2 text-xs font-semibold bg-white border border-slate-200 hover:bg-slate-50 rounded-lg inline-flex items-center gap-1.5"
        >
          <CheckCheck className="w-4 h-4 text-[#0D9488]" /> Mark All Read
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
        {items.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">No notifications yet.</div>
        ) : (
          items.map((n) => (
            <div
              key={String(n.id)}
              className={`p-4 flex items-start justify-between gap-4 ${
                Number(n.is_read) === 0 ? 'bg-teal-50/40' : ''
              }`}
            >
              <div className="flex items-start gap-3">
                <Bell className={`w-4 h-4 mt-0.5 ${Number(n.is_read) === 0 ? 'text-[#0D9488]' : 'text-slate-400'}`} />
                <div>
                  <div className="text-xs font-bold text-[#0F2342]">
                    {String(n.title)}{' '}
                    <span className="font-normal text-slate-400">· {String(n.notification_type)}</span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5">{String(n.message)}</p>
                  <p className="text-[11px] font-mono text-slate-400 mt-1">{formatDateTimeIST(String(n.created_at))}</p>
                </div>
              </div>
              {Number(n.is_read) === 0 && (
                <button
                  onClick={() => markRead(String(n.id))}
                  className="text-xs font-semibold text-[#0D9488] shrink-0"
                >
                  Mark Read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export function SystemSettingsView() {
  const { settings, refreshSettings, hasPermission, notify } = useAuth();
  const [form, setForm] = useState<Record<string, string>>(settings);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      await apiRequest('/api/ops/settings', {
        method: 'PUT',
        body: JSON.stringify({ settings: form }),
      });
      await refreshSettings();
      notify('success', 'System settings updated.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  }

  const fields = [
    ['hospital_name', 'Hospital Name'],
    ['app_name', 'Application Short Name'],
    ['hospital_address', 'Hospital Campus Address'],
    ['hospital_contact', 'Contact Information'],
    ['financial_year', 'Active Financial Year (e.g. 2026-27)'],
    ['asset_code_prefix', 'Asset Code Prefix'],
    ['outward_prefix', 'Outward Gate Pass Prefix (default: OUT)'],
    ['inward_prefix', 'Inward Gate Pass Prefix (default: IN)'],
    ['transfer_prefix', 'Transfer Prefix (default: TRF)'],
    ['repair_prefix', 'Repair Prefix (default: REP)'],
    ['date_format', 'Date Display Format'],
    ['timezone', 'System Timezone'],
  ];

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h2 className="text-xl font-bold text-[#0F2342]">System Administration &amp; Settings</h2>
        <p className="text-xs text-slate-500">
          Configure institution details, financial year, and gate pass document numbering prefixes.
        </p>
      </div>

      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {fields.map(([key, label]) => (
            <div key={key} className={key === 'hospital_address' || key === 'hospital_contact' ? 'sm:col-span-2' : ''}>
              <label className="block font-semibold text-slate-700 mb-1">{label}</label>
              <input
                disabled={!hasPermission('settings', 'configure')}
                value={form[key] ?? ''}
                onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
              />
            </div>
          ))}
        </div>

        {hasPermission('settings', 'configure') && (
          <div className="flex justify-end pt-3 border-t border-slate-200">
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold rounded-lg inline-flex items-center gap-1.5"
            >
              <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
