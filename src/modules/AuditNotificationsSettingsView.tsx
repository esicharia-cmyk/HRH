import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  Mail,
  RefreshCw,
  Save,
  Search,
  Send,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { formatDateTimeIST } from '../lib/format';
import type { EmailRuleDto, EmailTemplateDto, SmtpConfigDto } from '../types/ham';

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
  const canConfigure = hasPermission('settings', 'configure');
  const [activeTab, setActiveTab] = useState<'general' | 'smtp' | 'rules' | 'templates' | 'logs'>('general');

  // General Settings
  const [form, setForm] = useState<Record<string, string>>(settings);
  const [saving, setSaving] = useState(false);

  // SMTP State
  const [smtpForm, setSmtpForm] = useState<SmtpConfigDto & { password: string }>({
    provider: 'Custom SMTP',
    host: '',
    port: 587,
    secure_mode: 'STARTTLS',
    username: '',
    password: '',
    has_password: false,
    from_email: '',
    from_name: 'HAM-GPMS — Haria L G Rotary Hospital',
    reply_to_email: '',
    is_active: false,
    last_tested_at: null,
    last_test_status: null,
    last_test_error: null,
    encryption_key_configured: true,
  });
  const [testRecipient, setTestRecipient] = useState('');
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [sendingTest, setSendingTest] = useState(false);

  // Rules, Templates & Logs
  const [rules, setRules] = useState<EmailRuleDto[]>([]);
  const [templates, setTemplates] = useState<EmailTemplateDto[]>([]);
  const [selectedTplKey, setSelectedTplKey] = useState('');
  const [logs, setLogs] = useState<Array<Record<string, unknown>>>([]);
  const [queueItems, setQueueItems] = useState<Array<Record<string, unknown>>>([]);
  const [logStatusFilter, setLogStatusFilter] = useState<'All' | 'Sent' | 'Failed' | 'Test'>('All');
  const [processingQueue, setProcessingQueue] = useState(false);

  useEffect(() => {
    setForm(settings);
  }, [settings]);

  async function loadEmailData() {
    if (!canConfigure) return;
    try {
      const [cfgRes, rulesRes, tplRes, logsRes] = await Promise.all([
        apiRequest<{ config: SmtpConfigDto }>('/api/email/smtp-config'),
        apiRequest<{ rules: EmailRuleDto[] }>('/api/email/rules'),
        apiRequest<{ templates: EmailTemplateDto[] }>('/api/email/templates'),
        apiRequest<{ logs: Array<Record<string, unknown>>; queue: Array<Record<string, unknown>> }>('/api/email/logs'),
      ]);
      if (cfgRes.config) {
        setSmtpForm((prev) => ({
          ...prev,
          ...cfgRes.config,
          password: '',
        }));
      }
      setRules(rulesRes.rules || []);
      setTemplates(tplRes.templates || []);
      if (tplRes.templates?.length && !selectedTplKey) {
        setSelectedTplKey(tplRes.templates[0].template_key);
      }
      setLogs(logsRes.logs || []);
      setQueueItems(logsRes.queue || []);
    } catch {
      // ignore on non-privileged view
    }
  }

  useEffect(() => {
    if (canConfigure && activeTab !== 'general') {
      loadEmailData();
    }
  }, [activeTab, canConfigure]);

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

  async function handleSaveSmtp(e: React.FormEvent) {
    e.preventDefault();
    setSavingSmtp(true);
    try {
      await apiRequest('/api/email/smtp-config', {
        method: 'PUT',
        body: JSON.stringify({
          provider: smtpForm.provider,
          host: smtpForm.host,
          port: Number(smtpForm.port),
          secure_mode: smtpForm.secure_mode,
          username: smtpForm.username,
          password: smtpForm.password || undefined,
          from_email: smtpForm.from_email,
          from_name: smtpForm.from_name,
          reply_to_email: smtpForm.reply_to_email,
          is_active: smtpForm.is_active,
        }),
      });
      notify('success', 'SMTP configuration saved securely.');
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save SMTP configuration');
    } finally {
      setSavingSmtp(false);
    }
  }

  async function handleTestConnection() {
    setTestingConn(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/email/smtp-test-connection', {
        method: 'POST',
        body: JSON.stringify({
          host: smtpForm.host,
          port: Number(smtpForm.port),
          secure_mode: smtpForm.secure_mode,
          username: smtpForm.username,
          password: smtpForm.password || undefined,
        }),
      });
      notify('success', res.message || 'SMTP connection verified.');
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'SMTP connection failed');
      await loadEmailData();
    } finally {
      setTestingConn(false);
    }
  }

  async function handleSendTestEmail() {
    if (!testRecipient.trim()) {
      notify('error', 'Enter a recipient email address for the test email.');
      return;
    }
    setSendingTest(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/email/smtp-send-test', {
        method: 'POST',
        body: JSON.stringify({ to_email: testRecipient.trim() }),
      });
      notify('success', res.message || 'Test email sent.');
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to send test email');
      await loadEmailData();
    } finally {
      setSendingTest(false);
    }
  }

  async function handleSaveRule(rule: EmailRuleDto) {
    try {
      await apiRequest(`/api/email/rules/${rule.event_key}`, {
        method: 'PUT',
        body: JSON.stringify(rule),
      });
      notify('success', `Saved notification rule: ${rule.event_label}`);
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save notification rule');
    }
  }

  const activeTemplate = templates.find((t) => t.template_key === selectedTplKey) || templates[0];

  async function handleSaveTemplate(tpl: EmailTemplateDto) {
    try {
      await apiRequest(`/api/email/templates/${tpl.template_key}`, {
        method: 'PUT',
        body: JSON.stringify({
          template_name: tpl.template_name,
          subject_template: tpl.subject_template,
          body_html_template: tpl.body_html_template,
          body_text_template: tpl.body_text_template,
          is_active: tpl.is_active,
        }),
      });
      notify('success', `Template '${tpl.template_name}' updated.`);
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save email template');
    }
  }

  async function handleRetryEmail(id: string) {
    try {
      await apiRequest(`/api/email/logs/${id}/retry`, { method: 'POST' });
      notify('success', 'Email re-queued for immediate delivery.');
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Retry failed');
    }
  }

  async function handleProcessQueueNow() {
    setProcessingQueue(true);
    try {
      const res = await apiRequest<{ processed: number; sent: number; failed: number }>(
        '/api/email/process-queue',
        {
          method: 'POST',
          body: JSON.stringify({ run_reminders: true }),
        }
      );
      notify('success', `Queue processed: ${res.sent} sent, ${res.failed} failed (${res.processed} checked).`);
      await loadEmailData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Queue processing failed');
    } finally {
      setProcessingQueue(false);
    }
  }

  const filteredLogs = useMemo(() => {
    if (logStatusFilter === 'All') return logs;
    return logs.filter((l) => String(l.status) === logStatusFilter);
  }, [logs, logStatusFilter]);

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
    <div className="space-y-5 max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F2342]">System Administration, SMTP &amp; Email Settings</h2>
          <p className="text-xs text-slate-500">
            Configure institution details, SMTP mail server, automated email rules, templates, and delivery logs.
          </p>
        </div>

        {canConfigure && (
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {[
              ['general', 'General Settings'],
              ['smtp', 'SMTP Configuration'],
              ['rules', 'Notification Rules (12)'],
              ['templates', 'Email Templates'],
              ['logs', 'Email Logs & Queue'],
            ].map(([k, l]) => (
              <button
                key={k}
                onClick={() => setActiveTab(k as typeof activeTab)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md ${
                  activeTab === k ? 'bg-white text-[#0F2342] shadow-sm' : 'text-slate-600'
                }`}
              >
                {l}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* TAB 1: GENERAL SETTINGS */}
      {activeTab === 'general' && (
        <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs max-w-4xl">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {fields.map(([key, label]) => (
              <div key={key} className={key === 'hospital_address' || key === 'hospital_contact' ? 'sm:col-span-2' : ''}>
                <label className="block font-semibold text-slate-700 mb-1">{label}</label>
                <input
                  disabled={!canConfigure}
                  value={form[key] ?? ''}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-50"
                />
              </div>
            ))}
          </div>

          {canConfigure && (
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
      )}

      {/* TAB 2: SMTP CONFIGURATION */}
      {activeTab === 'smtp' && canConfigure && (
        <div className="space-y-4 max-w-4xl">
          {!smtpForm.encryption_key_configured && (
            <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2 text-xs text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <strong>Security Notice:</strong> <code>SMTP_ENCRYPTION_KEY</code> is not set in environment variables.
                Using fallback derived key; set a 32-character <code>SMTP_ENCRYPTION_KEY</code> in production for strict
                AES-256-GCM secret isolation.
              </div>
            </div>
          )}

          <form onSubmit={handleSaveSmtp} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <Server className="w-4 h-4 text-[#0D9488]" />
                <h3 className="text-sm font-bold text-[#0F2342]">Outbound SMTP Server Credentials</h3>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer font-semibold text-[#0F2342]">
                <input
                  type="checkbox"
                  checked={smtpForm.is_active}
                  onChange={(e) => setSmtpForm({ ...smtpForm, is_active: e.target.checked })}
                />
                Enable Automated Email Dispatch
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Provider Preset</label>
                <select
                  value={smtpForm.provider}
                  onChange={(e) => {
                    const p = e.target.value;
                    const presets: Record<string, { host: string; port: number; secure_mode: 'STARTTLS' | 'SSL' }> = {
                      'Gmail / Google Workspace': { host: 'smtp.gmail.com', port: 587, secure_mode: 'STARTTLS' },
                      'Microsoft 365 / Outlook': { host: 'smtp.office365.com', port: 587, secure_mode: 'STARTTLS' },
                      'Amazon SES': { host: 'email-smtp.ap-south-1.amazonaws.com', port: 587, secure_mode: 'STARTTLS' },
                      'Zoho Mail': { host: 'smtp.zoho.in', port: 465, secure_mode: 'SSL' },
                    };
                    const pre = presets[p];
                    setSmtpForm((prev) => ({
                      ...prev,
                      provider: p,
                      ...(pre ? { host: pre.host, port: pre.port, secure_mode: pre.secure_mode } : {}),
                    }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Custom SMTP">Custom SMTP</option>
                  <option value="Gmail / Google Workspace">Gmail / Google Workspace</option>
                  <option value="Microsoft 365 / Outlook">Microsoft 365 / Outlook</option>
                  <option value="Amazon SES">Amazon SES</option>
                  <option value="Zoho Mail">Zoho Mail</option>
                </select>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">SMTP Host *</label>
                <input
                  required
                  value={smtpForm.host}
                  onChange={(e) => setSmtpForm({ ...smtpForm, host: e.target.value })}
                  placeholder="smtp.hospital.org"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Port *</label>
                  <input
                    type="number"
                    required
                    value={smtpForm.port}
                    onChange={(e) => setSmtpForm({ ...smtpForm, port: Number(e.target.value) || 587 })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Encryption *</label>
                  <select
                    value={smtpForm.secure_mode}
                    onChange={(e) =>
                      setSmtpForm({ ...smtpForm, secure_mode: e.target.value as SmtpConfigDto['secure_mode'] })
                    }
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="STARTTLS">STARTTLS</option>
                    <option value="TLS">TLS</option>
                    <option value="SSL">SSL</option>
                    <option value="NONE">NONE</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">SMTP Username</label>
                <input
                  value={smtpForm.username}
                  onChange={(e) => setSmtpForm({ ...smtpForm, username: e.target.value })}
                  placeholder="alerts@hlgrotaryhospital.org"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  SMTP Password {smtpForm.has_password ? '(Encrypted & Stored)' : ''}
                </label>
                <input
                  type="password"
                  value={smtpForm.password}
                  onChange={(e) => setSmtpForm({ ...smtpForm, password: e.target.value })}
                  placeholder={smtpForm.has_password ? 'Leave blank to keep stored secret' : 'Enter SMTP password'}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">From Email *</label>
                <input
                  type="email"
                  required
                  value={smtpForm.from_email}
                  onChange={(e) => setSmtpForm({ ...smtpForm, from_email: e.target.value })}
                  placeholder="noreply@hlgrotaryhospital.org"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">From Display Name</label>
                <input
                  value={smtpForm.from_name}
                  onChange={(e) => setSmtpForm({ ...smtpForm, from_name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Reply-To Email</label>
                <input
                  type="email"
                  value={smtpForm.reply_to_email}
                  onChange={(e) => setSmtpForm({ ...smtpForm, reply_to_email: e.target.value })}
                  placeholder="biomedical@hlgrotaryhospital.org"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            {smtpForm.last_tested_at && (
              <div
                className={`p-3 rounded-lg border flex items-center justify-between ${
                  smtpForm.last_test_status === 'Success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}
              >
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>
                    Last Test: <strong>{smtpForm.last_test_status}</strong> at{' '}
                    <span className="font-mono">{formatDateTimeIST(smtpForm.last_tested_at)}</span>
                    {smtpForm.last_test_error ? ` — ${smtpForm.last_test_error}` : ''}
                  </span>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
              <button
                type="button"
                disabled={testingConn}
                onClick={handleTestConnection}
                className="px-4 py-2 border border-slate-300 hover:bg-slate-50 rounded-lg font-semibold inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-[#0D9488]" />
                {testingConn ? 'Testing Connection...' : 'Test SMTP Connection'}
              </button>

              <button
                type="submit"
                disabled={savingSmtp}
                className="px-5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold rounded-lg inline-flex items-center gap-1.5"
              >
                <Save className="w-3.5 h-3.5" /> {savingSmtp ? 'Saving...' : 'Save SMTP Configuration'}
              </button>
            </div>
          </form>

          {/* Send Test Email Card */}
          <div className="bg-white border border-slate-200 rounded-lg p-5 text-xs space-y-3">
            <h4 className="font-bold text-[#0F2342] flex items-center gap-2">
              <Mail className="w-4 h-4 text-[#0D9488]" /> Send Test Email
            </h4>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="email"
                value={testRecipient}
                onChange={(e) => setTestRecipient(e.target.value)}
                placeholder="recipient@hospital.org"
                className="flex-1 min-w-[240px] px-3 py-2 border border-slate-300 rounded-lg"
              />
              <button
                type="button"
                disabled={sendingTest}
                onClick={handleSendTestEmail}
                className="px-4 py-2 bg-[#0F2342] hover:bg-[#19345E] text-white font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
              >
                <Send className="w-3.5 h-3.5" /> {sendingTest ? 'Sending...' : 'Send Test Email'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: NOTIFICATION RULES (12 EVENTS) */}
      {activeTab === 'rules' && canConfigure && (
        <div className="space-y-3">
          {rules.map((rule) => (
            <div key={rule.event_key} className="bg-white border border-slate-200 rounded-lg p-4 text-xs space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold text-sm text-[#0F2342]">{rule.event_label}</span>
                  <span className="ml-2 font-mono text-[11px] text-slate-400">{rule.event_key}</span>
                </div>
                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={rule.is_enabled}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) => (r.event_key === rule.event_key ? { ...r, is_enabled: e.target.checked } : r))
                        )
                      }
                    />
                    Enabled
                  </label>
                  <button
                    type="button"
                    onClick={() => handleSaveRule(rule)}
                    className="px-3 py-1.5 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold rounded-md inline-flex items-center gap-1"
                  >
                    <Save className="w-3 h-3" /> Save Rule
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-4 text-[11px] text-slate-700">
                {(
                  [
                    ['notify_requester', 'Requester'],
                    ['notify_department_hod', 'Dept HOD'],
                    ['notify_biomedical', 'Biomedical'],
                    ['notify_it', 'IT Dept'],
                    ['notify_admin', 'Administration'],
                    ['notify_security', 'Security Gate'],
                    ['notify_accounts', 'Accounts'],
                    ['notify_vendor', 'Vendor Email'],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(rule[field])}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) => (r.event_key === rule.event_key ? { ...r, [field]: e.target.checked } : r))
                        )
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[10px] text-slate-500 mb-0.5">
                    Additional Static Recipient Emails (comma-separated)
                  </label>
                  <input
                    value={rule.recipient_emails || ''}
                    onChange={(e) =>
                      setRules((prev) =>
                        prev.map((r) =>
                          r.event_key === rule.event_key ? { ...r, recipient_emails: e.target.value } : r
                        )
                      )
                    }
                    placeholder="hod.biomedical@hospital.org, audit@hospital.org"
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-0.5">Reminder Days Before</label>
                    <input
                      type="number"
                      min={0}
                      value={rule.reminder_days_before}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) =>
                            r.event_key === rule.event_key
                              ? { ...r, reminder_days_before: Number(e.target.value) || 0 }
                              : r
                          )
                        )
                      }
                      className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500 mb-0.5">Overdue Esc. Days</label>
                    <input
                      type="number"
                      min={0}
                      value={rule.overdue_escalation_days}
                      onChange={(e) =>
                        setRules((prev) =>
                          prev.map((r) =>
                            r.event_key === rule.event_key
                              ? { ...r, overdue_escalation_days: Number(e.target.value) || 0 }
                              : r
                          )
                        )
                      }
                      className="w-full px-2 py-1.5 border border-slate-300 rounded font-mono"
                    />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 4: EMAIL TEMPLATES */}
      {activeTab === 'templates' && canConfigure && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg p-2 space-y-1 max-h-[600px] overflow-y-auto">
            {templates.map((t) => (
              <button
                key={t.template_key}
                onClick={() => setSelectedTplKey(t.template_key)}
                className={`w-full text-left px-3 py-2 rounded-md ${
                  selectedTplKey === t.template_key
                    ? 'bg-[#0F2342] text-white font-semibold'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                <div>{t.template_name}</div>
                <div className="text-[10px] opacity-70 font-mono">{t.event_key}</div>
              </button>
            ))}
          </div>

          {activeTemplate && (
            <div className="lg:col-span-8 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h3 className="text-sm font-bold text-[#0F2342]">{activeTemplate.template_name}</h3>
                  <p className="text-[11px] text-slate-400">
                    Placeholders: <code>{'{{pass_number}}'}</code>, <code>{'{{department_name}}'}</code>,{' '}
                    <code>{'{{vendor_name}}'}</code>, <code>{'{{total_returnable_qty}}'}</code>,{' '}
                    <code>{'{{total_non_returnable_qty}}'}</code>, <code>{'{{items_summary}}'}</code>,{' '}
                    <code>{'{{expected_return_date}}'}</code>, <code>{'{{app_url}}'}</code>
                  </p>
                </div>
                <label className="inline-flex items-center gap-1.5 cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={activeTemplate.is_active}
                    onChange={(e) =>
                      setTemplates((prev) =>
                        prev.map((t) =>
                          t.template_key === activeTemplate.template_key
                            ? { ...t, is_active: e.target.checked }
                            : t
                        )
                      )
                    }
                  />
                  Active
                </label>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Subject Template</label>
                <input
                  value={activeTemplate.subject_template}
                  onChange={(e) =>
                    setTemplates((prev) =>
                      prev.map((t) =>
                        t.template_key === activeTemplate.template_key
                          ? { ...t, subject_template: e.target.value }
                          : t
                      )
                    )
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">HTML Body Template</label>
                <textarea
                  rows={8}
                  value={activeTemplate.body_html_template}
                  onChange={(e) =>
                    setTemplates((prev) =>
                      prev.map((t) =>
                        t.template_key === activeTemplate.template_key
                          ? { ...t, body_html_template: e.target.value }
                          : t
                      )
                    )
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Plain Text Fallback Template</label>
                <textarea
                  rows={4}
                  value={activeTemplate.body_text_template}
                  onChange={(e) =>
                    setTemplates((prev) =>
                      prev.map((t) =>
                        t.template_key === activeTemplate.template_key
                          ? { ...t, body_text_template: e.target.value }
                          : t
                      )
                    )
                  }
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono text-[11px]"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => handleSaveTemplate(activeTemplate)}
                  className="px-4 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold rounded-lg inline-flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" /> Save Template
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: EMAIL LOGS & QUEUE */}
      {activeTab === 'logs' && canConfigure && (
        <div className="space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-slate-700">Status Filter:</span>
              {(['All', 'Sent', 'Failed', 'Test'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setLogStatusFilter(st)}
                  className={`px-2.5 py-1 rounded font-semibold ${
                    logStatusFilter === st ? 'bg-[#0F2342] text-white' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {st}
                </button>
              ))}
              <span className="text-slate-400 ml-2">Pending Outbox Queue: {queueItems.length}</span>
            </div>

            <button
              type="button"
              disabled={processingQueue}
              onClick={handleProcessQueueNow}
              className="px-3.5 py-2 bg-[#0D9488] hover:bg-[#0F766E] text-white font-semibold rounded-lg inline-flex items-center gap-1.5 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${processingQueue ? 'animate-spin' : ''}`} />
              {processingQueue ? 'Processing...' : 'Process Outbox & Reminders Now'}
            </button>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                  <th className="py-2.5 px-4">Timestamp (IST)</th>
                  <th className="py-2.5 px-4">Event Key</th>
                  <th className="py-2.5 px-4">Recipient</th>
                  <th className="py-2.5 px-4">Subject</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4">Error / Message ID</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      No email logs found.
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((l) => (
                    <tr key={String(l.id)} className="hover:bg-slate-50">
                      <td className="py-2 px-4 font-mono tabular-nums whitespace-nowrap">
                        {formatDateTimeIST(String(l.sent_at || l.created_at))}
                      </td>
                      <td className="py-2 px-4 font-mono">{String(l.event_key)}</td>
                      <td className="py-2 px-4">{String(l.recipient_email)}</td>
                      <td className="py-2 px-4 max-w-xs truncate">{String(l.subject)}</td>
                      <td className="py-2 px-4 font-bold">
                        <span
                          className={
                            l.status === 'Failed'
                              ? 'text-[#DC2626]'
                              : l.status === 'Sent'
                                ? 'text-[#16A34A]'
                                : 'text-[#2563EB]'
                          }
                        >
                          {String(l.status)}
                        </span>
                      </td>
                      <td className="py-2 px-4 text-[11px] text-slate-500 max-w-xs truncate">
                        {String(l.error_message || l.provider_message_id || '—')}
                      </td>
                      <td className="py-2 px-4 text-right">
                        {l.status === 'Failed' && (
                          <button
                            onClick={() => handleRetryEmail(String(l.id))}
                            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 rounded font-semibold text-[#0F2342]"
                          >
                            Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
