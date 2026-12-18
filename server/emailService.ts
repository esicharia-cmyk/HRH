import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { db, nowIsoIst, todayDateIst } from './db.ts';
import { DEFAULT_EMAIL_RULES, DEFAULT_EMAIL_TEMPLATES } from './emailDefaults.ts';
import { getSupabaseAdmin } from './supabaseAdmin.ts';

export type SecureMode = 'SSL' | 'TLS' | 'STARTTLS' | 'NONE';

export interface SmtpConfigRecord {
  id: string;
  provider: string;
  host: string;
  port: number;
  secure_mode: SecureMode;
  username: string;
  encrypted_password: string | null;
  encryption_iv: string | null;
  encryption_tag: string | null;
  from_email: string;
  from_name: string;
  reply_to_email: string | null;
  is_active: boolean;
  last_tested_at: string | null;
  last_test_status: string | null;
  last_test_error: string | null;
}

export interface EmailSendPayload {
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
}

export interface EmailTransportResult {
  messageId: string;
  response: string;
  accepted: string[];
  rejected: string[];
}

export interface EmailTransport {
  verify(): Promise<void>;
  sendMail(payload: EmailSendPayload): Promise<EmailTransportResult>;
}

const BACKOFF_MINUTES = [1, 5, 15, 60, 240];

function getEncryptionKey(): Buffer {
  const secret = process.env.SMTP_ENCRYPTION_KEY;
  if (!secret || secret.trim().length < 8) {
    throw new Error(
      'SMTP_ENCRYPTION_KEY environment variable is not configured (minimum 8 characters required for AES-256-GCM).'
    );
  }
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptSmtpPassword(plainText: string): {
  encrypted_password: string;
  encryption_iv: string;
  encryption_tag: string;
} {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    encrypted_password: encrypted.toString('base64'),
    encryption_iv: iv.toString('base64'),
    encryption_tag: tag.toString('base64'),
  };
}

export function decryptSmtpPassword(
  encryptedPassword: string | null,
  ivB64: string | null,
  tagB64: string | null
): string {
  if (!encryptedPassword || !ivB64 || !tagB64) return '';
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedPassword, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export class NodemailerEmailTransport implements EmailTransport {
  private transporter: ReturnType<typeof nodemailer.createTransport>;

  constructor(config: {
    host: string;
    port: number;
    secure_mode: SecureMode;
    username: string;
    password: string;
  }) {
    const mode = config.secure_mode;
    const isSsl = mode === 'SSL' || (config.port === 465 && mode !== 'NONE');
    this.transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port,
      secure: isSsl,
      requireTLS: mode === 'STARTTLS',
      ignoreTLS: mode === 'NONE',
      auth: config.username
        ? {
            user: config.username,
            pass: config.password,
          }
        : undefined,
      connectionTimeout: 12_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
  }

  async verify(): Promise<void> {
    await this.transporter.verify();
  }

  async sendMail(payload: EmailSendPayload): Promise<EmailTransportResult> {
    const info = await this.transporter.sendMail({
      from: payload.from,
      to: payload.to.join(', '),
      cc: payload.cc && payload.cc.length > 0 ? payload.cc.join(', ') : undefined,
      replyTo: payload.replyTo || undefined,
      subject: payload.subject,
      html: payload.html,
      text: payload.text,
    });
    return {
      messageId: String(info.messageId || ''),
      response: String(info.response || 'Accepted'),
      accepted: Array.isArray(info.accepted) ? info.accepted.map(String) : [],
      rejected: Array.isArray(info.rejected) ? info.rejected.map(String) : [],
    };
  }
}

function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function getAppUrl(): string {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/+$/, '');
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL.replace(/\/+$/, '')}`;
  return 'http://localhost:3000';
}

export async function getRawSmtpConfig(): Promise<SmtpConfigRecord | null> {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data, error } = await supa
      .from('smtp_settings')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return {
      id: String(data.id),
      provider: String(data.provider || 'smtp'),
      host: String(data.host || ''),
      port: Number(data.port || 587),
      secure_mode: (String(data.secure_mode || 'TLS') as SecureMode),
      username: String(data.username || ''),
      encrypted_password: data.encrypted_password ? String(data.encrypted_password) : null,
      encryption_iv: data.encryption_iv ? String(data.encryption_iv) : null,
      encryption_tag: data.encryption_tag ? String(data.encryption_tag) : null,
      from_email: String(data.from_email || ''),
      from_name: String(data.from_name || 'HAM-GPMS — Haria L G Rotary Hospital'),
      reply_to_email: data.reply_to_email ? String(data.reply_to_email) : null,
      is_active: Boolean(data.is_active),
      last_tested_at: data.last_tested_at ? String(data.last_tested_at) : null,
      last_test_status: data.last_test_status ? String(data.last_test_status) : null,
      last_test_error: data.last_test_error ? String(data.last_test_error) : null,
    };
  }

  const row = db
    .prepare('SELECT * FROM smtp_settings ORDER BY updated_at DESC LIMIT 1')
    .get() as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    provider: String(row.provider || 'smtp'),
    host: String(row.host || ''),
    port: Number(row.port || 587),
    secure_mode: (String(row.secure_mode || 'TLS') as SecureMode),
    username: String(row.username || ''),
    encrypted_password: row.encrypted_password ? String(row.encrypted_password) : null,
    encryption_iv: row.encryption_iv ? String(row.encryption_iv) : null,
    encryption_tag: row.encryption_tag ? String(row.encryption_tag) : null,
    from_email: String(row.from_email || ''),
    from_name: String(row.from_name || 'HAM-GPMS — Haria L G Rotary Hospital'),
    reply_to_email: row.reply_to_email ? String(row.reply_to_email) : null,
    is_active: Number(row.is_active) === 1,
    last_tested_at: row.last_tested_at ? String(row.last_tested_at) : null,
    last_test_status: row.last_test_status ? String(row.last_test_status) : null,
    last_test_error: row.last_test_error ? String(row.last_test_error) : null,
  };
}

export async function createConfiguredTransport(): Promise<{
  config: SmtpConfigRecord;
  transport: NodemailerEmailTransport;
}> {
  const config = await getRawSmtpConfig();
  if (!config || !config.host) {
    throw new Error('SMTP server host is not configured.');
  }
  const password = decryptSmtpPassword(
    config.encrypted_password,
    config.encryption_iv,
    config.encryption_tag
  );
  const transport = new NodemailerEmailTransport({
    host: config.host,
    port: config.port,
    secure_mode: config.secure_mode,
    username: config.username,
    password,
  });
  return { config, transport };
}

export async function insertEmailLog(entry: {
  queue_id?: string | null;
  event_key: string;
  related_module?: string | null;
  related_id?: string | null;
  recipient_emails: string[];
  subject: string;
  smtp_host?: string | null;
  smtp_port?: number | null;
  status: 'Accepted' | 'Failed' | 'Test';
  smtp_message_id?: string | null;
  smtp_response?: string | null;
  accepted_recipients?: string[];
  rejected_recipients?: string[];
  error_message?: string | null;
  attempt_number?: number;
  triggered_by?: string | null;
}): Promise<void> {
  const supa = getSupabaseAdmin();
  if (supa) {
    await supa
      .from('email_logs')
      .insert({
        id: crypto.randomUUID(),
        queue_id: entry.queue_id ?? null,
        event_key: entry.event_key,
        related_module: entry.related_module ?? null,
        related_id: entry.related_id ?? null,
        recipient_emails: entry.recipient_emails,
        subject: entry.subject,
        smtp_host: entry.smtp_host ?? null,
        smtp_port: entry.smtp_port ?? null,
        status: entry.status,
        smtp_message_id: entry.smtp_message_id ?? null,
        smtp_response: entry.smtp_response ?? null,
        accepted_recipients: entry.accepted_recipients ?? [],
        rejected_recipients: entry.rejected_recipients ?? [],
        error_message: entry.error_message ?? null,
        attempt_number: entry.attempt_number ?? 1,
        triggered_by: entry.triggered_by ?? null,
      })
      .then(() => null, () => null);
    return;
  }

  db.prepare(
    `INSERT INTO email_logs (
      id, queue_id, event_key, related_module, related_id, recipient_emails, subject,
      smtp_host, smtp_port, status, smtp_message_id, smtp_response,
      accepted_recipients, rejected_recipients, error_message, attempt_number, triggered_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    entry.queue_id ?? null,
    entry.event_key,
    entry.related_module ?? null,
    entry.related_id ?? null,
    JSON.stringify(entry.recipient_emails),
    entry.subject,
    entry.smtp_host ?? null,
    entry.smtp_port ?? null,
    entry.status,
    entry.smtp_message_id ?? null,
    entry.smtp_response ?? null,
    JSON.stringify(entry.accepted_recipients ?? []),
    JSON.stringify(entry.rejected_recipients ?? []),
    entry.error_message ?? null,
    entry.attempt_number ?? 1,
    entry.triggered_by ?? null,
    nowIsoIst()
  );
}

export interface EmailEventItem {
  asset_name: string;
  asset_code?: string | null;
  quantity: number;
  classification: 'returnable' | 'non_returnable';
  purpose?: string | null;
  destination?: string | null;
  expected_return_date?: string | null;
  estimated_value?: number | null;
}

export interface EnqueueEmailEventInput {
  eventKey: string;
  eventTitle: string;
  relatedModule: string;
  relatedId: string;
  passNumber: string;
  departmentId?: string | null;
  departmentName?: string | null;
  requesterId?: string | null;
  vendorId?: string | null;
  destinationName?: string | null;
  statusText: string;
  summaryMessage: string;
  remarksText?: string | null;
  stepRoleNames?: string[];
  extraEmails?: string[];
  items?: EmailEventItem[];
  dedupeKey?: string;
}

async function resolveRuleAndTemplate(eventKey: string): Promise<{
  rule: {
    is_enabled: boolean;
    recipient_roles: string[];
    recipient_emails: string;
    notify_requester: boolean;
    notify_department_hod: boolean;
    notify_biomedical: boolean;
    notify_it: boolean;
    notify_admin: boolean;
    notify_security: boolean;
    notify_accounts: boolean;
    notify_vendor: boolean;
    reminder_days_before: number;
    overdue_escalation_days: number;
  };
  template: {
    subject_template: string;
    body_html_template: string;
    body_text_template: string;
  };
}> {
  const fallbackRule =
    DEFAULT_EMAIL_RULES.find((r) => r.event_key === eventKey) || DEFAULT_EMAIL_RULES[0];
  const fallbackTpl =
    DEFAULT_EMAIL_TEMPLATES.find((t) => t.event_key === eventKey) || DEFAULT_EMAIL_TEMPLATES[0];

  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: rRow }, { data: tRow }] = await Promise.all([
      supa.from('email_notification_rules').select('*').eq('event_key', eventKey).maybeSingle(),
      supa
        .from('email_templates')
        .select('*')
        .eq('event_key', eventKey)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle(),
    ]);
    return {
      rule: rRow
        ? {
            is_enabled: Boolean(rRow.is_enabled),
            recipient_roles: Array.isArray(rRow.recipient_roles)
              ? rRow.recipient_roles.map(String)
              : [],
            recipient_emails: String(rRow.recipient_emails || ''),
            notify_requester: Boolean(rRow.notify_requester),
            notify_department_hod: Boolean(rRow.notify_department_hod),
            notify_biomedical: Boolean(rRow.notify_biomedical),
            notify_it: Boolean(rRow.notify_it),
            notify_admin: Boolean(rRow.notify_admin),
            notify_security: Boolean(rRow.notify_security),
            notify_accounts: Boolean(rRow.notify_accounts),
            notify_vendor: Boolean(rRow.notify_vendor),
            reminder_days_before: Number(rRow.reminder_days_before ?? 2),
            overdue_escalation_days: Number(rRow.overdue_escalation_days ?? 1),
          }
        : fallbackRule,
      template: tRow
        ? {
            subject_template: String(tRow.subject_template),
            body_html_template: String(tRow.body_html_template),
            body_text_template: String(tRow.body_text_template),
          }
        : fallbackTpl,
    };
  }

  const rRow = db
    .prepare('SELECT * FROM email_notification_rules WHERE event_key = ?')
    .get(eventKey) as Record<string, unknown> | undefined;
  const tRow = db
    .prepare('SELECT * FROM email_templates WHERE event_key = ? AND is_active = 1 LIMIT 1')
    .get(eventKey) as Record<string, unknown> | undefined;

  return {
    rule: rRow
      ? {
          is_enabled: Number(rRow.is_enabled) === 1,
          recipient_roles: (() => {
            try {
              const p = JSON.parse(String(rRow.recipient_roles || '[]'));
              return Array.isArray(p) ? p.map(String) : [];
            } catch {
              return [];
            }
          })(),
          recipient_emails: String(rRow.recipient_emails || ''),
          notify_requester: Number(rRow.notify_requester) === 1,
          notify_department_hod: Number(rRow.notify_department_hod) === 1,
          notify_biomedical: Number(rRow.notify_biomedical) === 1,
          notify_it: Number(rRow.notify_it) === 1,
          notify_admin: Number(rRow.notify_admin) === 1,
          notify_security: Number(rRow.notify_security) === 1,
          notify_accounts: Number(rRow.notify_accounts) === 1,
          notify_vendor: Number(rRow.notify_vendor) === 1,
          reminder_days_before: Number(rRow.reminder_days_before ?? 2),
          overdue_escalation_days: Number(rRow.overdue_escalation_days ?? 1),
        }
      : fallbackRule,
    template: tRow
      ? {
          subject_template: String(tRow.subject_template),
          body_html_template: String(tRow.body_html_template),
          body_text_template: String(tRow.body_text_template),
        }
      : fallbackTpl,
  };
}

async function resolveRecipients(
  rule: Awaited<ReturnType<typeof resolveRuleAndTemplate>>['rule'],
  input: EnqueueEmailEventInput
): Promise<string[]> {
  const emailSet = new Set<string>();
  const addEmail = (e: unknown) => {
    if (!e) return;
    const cleaned = String(e).trim().toLowerCase();
    if (isValidEmail(cleaned)) emailSet.add(cleaned);
  };

  for (const raw of (rule.recipient_emails || '').split(/[;,]/)) addEmail(raw);
  for (const raw of input.extraEmails || []) addEmail(raw);

  const roleNames = new Set<string>(rule.recipient_roles || []);
  for (const sr of input.stepRoleNames || []) roleNames.add(sr);
  if (rule.notify_department_hod) roleNames.add('Department HOD');
  if (rule.notify_biomedical) roleNames.add('Biomedical Department');
  if (rule.notify_it) roleNames.add('IT Department');
  if (rule.notify_admin) {
    roleNames.add('Administration Department');
    roleNames.add('Hospital Administrator');
  }
  if (rule.notify_security) {
    roleNames.add('Security Supervisor');
    roleNames.add('Security Gate Operator');
  }
  if (rule.notify_accounts) roleNames.add('Accounts Department');

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: profiles } = await supa
      .from('profiles')
      .select('id, email, department_id, account_status, roles:role_id(name, code)')
      .eq('account_status', 'Active');

    for (const p of profiles || []) {
      const roleObj = Array.isArray(p.roles) ? p.roles[0] : p.roles;
      const rName = roleObj ? String((roleObj as Record<string, unknown>).name || '') : '';
      if (input.requesterId && rule.notify_requester && String(p.id) === input.requesterId) {
        addEmail(p.email);
      }
      if (roleNames.has(rName)) {
        if (
          rName === 'Department HOD' &&
          input.departmentId &&
          p.department_id &&
          String(p.department_id) !== input.departmentId
        ) {
          continue;
        }
        addEmail(p.email);
      }
    }

    if (rule.notify_vendor && input.vendorId) {
      const { data: v } = await supa
        .from('vendors')
        .select('email')
        .eq('id', input.vendorId)
        .maybeSingle();
      if (v?.email) addEmail(v.email);
    }

    if (rule.notify_department_hod && input.departmentId) {
      const { data: dept } = await supa
        .from('departments')
        .select('email')
        .eq('id', input.departmentId)
        .maybeSingle();
      if (dept?.email) addEmail(dept.email);
    }
  } else {
    const profiles = db
      .prepare(
        `SELECT p.id, p.email, p.department_id, r.name AS role_name
         FROM profiles p JOIN roles r ON r.id = p.role_id
         WHERE p.account_status = 'Active'`
      )
      .all() as Array<Record<string, unknown>>;

    for (const p of profiles) {
      const rName = String(p.role_name || '');
      if (input.requesterId && rule.notify_requester && String(p.id) === input.requesterId) {
        addEmail(p.email);
      }
      if (roleNames.has(rName)) {
        if (
          rName === 'Department HOD' &&
          input.departmentId &&
          p.department_id &&
          String(p.department_id) !== input.departmentId
        ) {
          continue;
        }
        addEmail(p.email);
      }
    }

    if (rule.notify_vendor && input.vendorId) {
      const v = db.prepare('SELECT email FROM vendors WHERE id = ?').get(input.vendorId) as
        | { email: string | null }
        | undefined;
      if (v?.email) addEmail(v.email);
    }

    if (rule.notify_department_hod && input.departmentId) {
      const d = db.prepare('SELECT email FROM departments WHERE id = ?').get(input.departmentId) as
        | { email: string | null }
        | undefined;
      if (d?.email) addEmail(d.email);
    }
  }

  return Array.from(emailSet);
}

function buildRenderedMessages(
  tpl: { subject_template: string; body_html_template: string; body_text_template: string },
  input: EnqueueEmailEventInput
): { subject: string; html: string; text: string } {
  const items = input.items || [];
  const totalOutward = items.reduce((s, i) => s + Number(i.quantity || 0), 0);
  const totalRet = items
    .filter((i) => i.classification !== 'non_returnable')
    .reduce((s, i) => s + Number(i.quantity || 0), 0);
  const totalNonRet = items
    .filter((i) => i.classification === 'non_returnable')
    .reduce((s, i) => s + Number(i.quantity || 0), 0);

  const itemsHtml =
    items.length === 0
      ? ''
      : `<table style="width:100%;border-collapse:collapse;margin-top:14px;font-size:12px;">
          <thead>
            <tr style="background:#0F2342;color:#FFFFFF;">
              <th style="padding:7px 8px;text-align:left;">Item</th>
              <th style="padding:7px 8px;text-align:left;">Classification</th>
              <th style="padding:7px 8px;text-align:right;">Qty</th>
              <th style="padding:7px 8px;text-align:left;">Purpose</th>
              <th style="padding:7px 8px;text-align:left;">Expected Return</th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map(
                (i) => `<tr>
                  <td style="padding:6px 8px;border:1px solid #E2E8F0;">${escapeHtml(i.asset_name)}${i.asset_code ? ` <span style="color:#64748B;">(${escapeHtml(i.asset_code)})</span>` : ''}</td>
                  <td style="padding:6px 8px;border:1px solid #E2E8F0;font-weight:600;color:${i.classification === 'non_returnable' ? '#B45309' : '#0F766E'};">${i.classification === 'non_returnable' ? 'Non-Returnable' : 'Returnable'}</td>
                  <td style="padding:6px 8px;border:1px solid #E2E8F0;text-align:right;">${escapeHtml(i.quantity)}</td>
                  <td style="padding:6px 8px;border:1px solid #E2E8F0;">${escapeHtml(i.purpose || '-')}</td>
                  <td style="padding:6px 8px;border:1px solid #E2E8F0;">${i.classification === 'non_returnable' ? 'Not Applicable' : escapeHtml(i.expected_return_date || '-')}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>`;

  const itemsText = items
    .map(
      (i) =>
        `- ${i.asset_name} (${i.classification === 'non_returnable' ? 'Non-Returnable' : 'Returnable'}) x ${i.quantity} | Purpose: ${i.purpose || '-'} | Expected Return: ${
          i.classification === 'non_returnable' ? 'Not Applicable' : i.expected_return_date || '-'
        }`
    )
    .join('\n');

  const vars: Record<string, string> = {
    event_title: input.eventTitle,
    pass_number: input.passNumber,
    department_name: input.departmentName || 'Hospital Department',
    destination_name: input.destinationName || 'Vendor / External Destination',
    total_outward_qty: String(totalOutward),
    total_returnable_qty: String(totalRet),
    total_non_returnable_qty: String(totalNonRet),
    total_expected_return_qty: String(totalRet),
    status_text: input.statusText,
    remarks_text: input.remarksText ? `— ${input.remarksText}` : '',
    summary_message: input.summaryMessage,
    app_link: getAppUrl(),
  };

  const replaceVars = (str: string, htmlMode: boolean) =>
    str.replace(/\{\{(\w+)\}\}/g, (_m, key: string) => {
      if (key === 'items_html') return itemsHtml;
      if (key === 'items_text') return itemsText;
      const v = vars[key] ?? '';
      return htmlMode && key !== 'app_link' ? escapeHtml(v) : v;
    });

  return {
    subject: replaceVars(tpl.subject_template, false),
    html: replaceVars(tpl.body_html_template, true),
    text: replaceVars(tpl.body_text_template, false),
  };
}

export async function enqueueEmailEvent(
  input: EnqueueEmailEventInput,
  options?: { deliverImmediately?: boolean }
): Promise<{ queued: boolean; queueId?: string; reason?: string }> {
  try {
    const { rule, template } = await resolveRuleAndTemplate(input.eventKey);
    if (!rule.is_enabled) {
      return { queued: false, reason: 'Rule disabled' };
    }

    const recipients = await resolveRecipients(rule, input);
    if (recipients.length === 0) {
      return { queued: false, reason: 'No matching recipients' };
    }

    const rendered = buildRenderedMessages(template, input);
    const queueId = crypto.randomUUID();
    const now = nowIsoIst();
    const supa = getSupabaseAdmin();

    if (supa) {
      if (input.dedupeKey) {
        const { data: existing } = await supa
          .from('email_queue')
          .select('id')
          .eq('dedupe_key', input.dedupeKey)
          .limit(1)
          .maybeSingle();
        if (existing) return { queued: false, reason: 'Deduplicated' };
      }
      const { error } = await supa.from('email_queue').insert({
        id: queueId,
        dedupe_key: input.dedupeKey ?? null,
        event_key: input.eventKey,
        related_module: input.relatedModule,
        related_id: input.relatedId,
        recipient_emails: recipients,
        cc_emails: [],
        subject: rendered.subject,
        body_html: rendered.html,
        body_text: rendered.text,
        payload: { pass_number: input.passNumber, event_key: input.eventKey },
        status: 'Pending',
        attempt_count: 0,
        max_attempts: 5,
        next_retry_at: now,
      });
      if (error) return { queued: false, reason: error.message };
    } else {
      if (input.dedupeKey) {
        const existing = db
          .prepare('SELECT id FROM email_queue WHERE dedupe_key = ? LIMIT 1')
          .get(input.dedupeKey);
        if (existing) return { queued: false, reason: 'Deduplicated' };
      }
      db.prepare(
        `INSERT INTO email_queue (
          id, dedupe_key, event_key, related_module, related_id, recipient_emails, cc_emails,
          subject, body_html, body_text, payload, status, attempt_count, max_attempts, next_retry_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 'Pending', 0, 5, ?, ?, ?)`
      ).run(
        queueId,
        input.dedupeKey ?? null,
        input.eventKey,
        input.relatedModule,
        input.relatedId,
        JSON.stringify(recipients),
        rendered.subject,
        rendered.html,
        rendered.text,
        JSON.stringify({ pass_number: input.passNumber, event_key: input.eventKey }),
        now,
        now,
        now
      );
    }

    if (options?.deliverImmediately !== false) {
      await processEmailQueue(3).catch(() => null);
    }
    return { queued: true, queueId };
  } catch (err) {
    console.error('enqueueEmailEvent non-fatal error:', err);
    return { queued: false, reason: err instanceof Error ? err.message : 'Queue error' };
  }
}

export async function processEmailQueue(limit = 20): Promise<{
  processed: number;
  sent: number;
  failed: number;
  skippedReason?: string;
}> {
  const config = await getRawSmtpConfig();
  if (!config || !config.is_active || !config.host || !config.from_email) {
    return { processed: 0, sent: 0, failed: 0, skippedReason: 'SMTP inactive or unconfigured' };
  }

  let transport: NodemailerEmailTransport;
  try {
    const built = await createConfiguredTransport();
    transport = built.transport;
  } catch (err) {
    return {
      processed: 0,
      sent: 0,
      failed: 0,
      skippedReason: err instanceof Error ? err.message : 'SMTP transport init failed',
    };
  }

  const now = nowIsoIst();
  const supa = getSupabaseAdmin();
  let dueJobs: Array<Record<string, unknown>> = [];

  if (supa) {
    const { data } = await supa
      .from('email_queue')
      .select('*')
      .in('status', ['Pending', 'Failed'])
      .lte('next_retry_at', now)
      .order('created_at', { ascending: true })
      .limit(limit);
    dueJobs = ((data || []) as Array<Record<string, unknown>>).filter(
      (j) => Number(j.attempt_count || 0) < Number(j.max_attempts || 5)
    );
  } else {
    dueJobs = db
      .prepare(
        `SELECT * FROM email_queue
         WHERE status IN ('Pending', 'Failed')
           AND attempt_count < max_attempts
           AND next_retry_at <= ?
         ORDER BY created_at ASC
         LIMIT ?`
      )
      .all(now, limit) as Array<Record<string, unknown>>;
  }

  let sent = 0;
  let failed = 0;

  for (const job of dueJobs) {
    const jobId = String(job.id);
    const attemptNum = Number(job.attempt_count || 0) + 1;
    const maxAttempts = Number(job.max_attempts || 5);
    const toList: string[] = Array.isArray(job.recipient_emails)
      ? job.recipient_emails.map(String)
      : (() => {
          try {
            return JSON.parse(String(job.recipient_emails || '[]')).map(String);
          } catch {
            return [];
          }
        })();

    if (toList.length === 0) continue;

    if (supa) {
      await supa
        .from('email_queue')
        .update({ status: 'Processing', locked_at: nowIsoIst(), updated_at: nowIsoIst() })
        .eq('id', jobId);
    } else {
      db.prepare("UPDATE email_queue SET status = 'Processing', locked_at = ?, updated_at = ? WHERE id = ?").run(
        nowIsoIst(),
        nowIsoIst(),
        jobId
      );
    }

    try {
      const fromHeader = config.from_name
        ? `"${config.from_name.replace(/"/g, '')}" <${config.from_email}>`
        : config.from_email;
      const res = await transport.sendMail({
        from: fromHeader,
        to: toList,
        replyTo: config.reply_to_email || undefined,
        subject: String(job.subject),
        html: String(job.body_html),
        text: String(job.body_text),
      });

      const doneAt = nowIsoIst();
      if (supa) {
        await supa
          .from('email_queue')
          .update({
            status: 'Sent',
            attempt_count: attemptNum,
            sent_at: doneAt,
            last_error: null,
            updated_at: doneAt,
          })
          .eq('id', jobId);
      } else {
        db.prepare(
          "UPDATE email_queue SET status = 'Sent', attempt_count = ?, sent_at = ?, last_error = NULL, updated_at = ? WHERE id = ?"
        ).run(attemptNum, doneAt, doneAt, jobId);
      }

      await insertEmailLog({
        queue_id: jobId,
        event_key: String(job.event_key),
        related_module: job.related_module ? String(job.related_module) : null,
        related_id: job.related_id ? String(job.related_id) : null,
        recipient_emails: toList,
        subject: String(job.subject),
        smtp_host: config.host,
        smtp_port: config.port,
        status: 'Accepted',
        smtp_message_id: res.messageId,
        smtp_response: res.response,
        accepted_recipients: res.accepted,
        rejected_recipients: res.rejected,
        attempt_number: attemptNum,
      });
      sent += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'SMTP delivery error';
      const backoffMin = BACKOFF_MINUTES[Math.min(attemptNum - 1, BACKOFF_MINUTES.length - 1)];
      const nextRetry = new Date(Date.now() + backoffMin * 60_000).toISOString();
      const errAt = nowIsoIst();

      if (supa) {
        await supa
          .from('email_queue')
          .update({
            status: 'Failed',
            attempt_count: attemptNum,
            next_retry_at: attemptNum >= maxAttempts ? errAt : nextRetry,
            last_error: msg,
            updated_at: errAt,
          })
          .eq('id', jobId);
      } else {
        db.prepare(
          "UPDATE email_queue SET status = 'Failed', attempt_count = ?, next_retry_at = ?, last_error = ?, updated_at = ? WHERE id = ?"
        ).run(attemptNum, attemptNum >= maxAttempts ? errAt : nextRetry, msg, errAt, jobId);
      }

      await insertEmailLog({
        queue_id: jobId,
        event_key: String(job.event_key),
        related_module: job.related_module ? String(job.related_module) : null,
        related_id: job.related_id ? String(job.related_id) : null,
        recipient_emails: toList,
        subject: String(job.subject),
        smtp_host: config.host,
        smtp_port: config.port,
        status: 'Failed',
        error_message: msg,
        attempt_number: attemptNum,
      });
      failed += 1;
    }
  }

  return { processed: dueJobs.length, sent, failed };
}

export async function runScheduledReturnableReminders(): Promise<{
  remindersQueued: number;
  overdueQueued: number;
}> {
  const today = todayDateIst();
  const [{ rule: remRule }, { rule: ovdRule }] = await Promise.all([
    resolveRuleAndTemplate('returnable_reminder'),
    resolveRuleAndTemplate('returnable_overdue'),
  ]);

  const supa = getSupabaseAdmin();
  let passes: Array<Record<string, unknown>> = [];
  let items: Array<Record<string, unknown>> = [];
  let deptMap = new Map<string, string>();

  if (supa) {
    const [{ data: pData }, { data: iData }, { data: dData }] = await Promise.all([
      supa
        .from('outward_gate_passes')
        .select('id, pass_number, requesting_department_id, requested_by, vendor_id, destination_name, expected_return_date, approval_status')
        .eq('approval_status', 'Approved & Dispatched'),
      supa
        .from('outward_gate_pass_items')
        .select('id, outward_pass_id, asset_name, asset_code, quantity_outward, quantity_returned, movement_classification, expected_return_date, purpose_name'),
      supa.from('departments').select('id, name'),
    ]);
    passes = (pData || []) as Array<Record<string, unknown>>;
    items = (iData || []) as Array<Record<string, unknown>>;
    for (const d of dData || []) deptMap.set(String(d.id), String(d.name));
  } else {
    passes = db
      .prepare(
        `SELECT id, pass_number, requesting_department_id, requested_by, vendor_id, destination_name, expected_return_date, approval_status
         FROM outward_gate_passes WHERE approval_status = 'Approved & Dispatched'`
      )
      .all() as Array<Record<string, unknown>>;
    items = db
      .prepare(
        `SELECT id, outward_pass_id, asset_name, asset_code, quantity_outward, quantity_returned, movement_classification, expected_return_date, purpose_name
         FROM outward_gate_pass_items`
      )
      .all() as Array<Record<string, unknown>>;
    const depts = db.prepare('SELECT id, name FROM departments').all() as Array<{ id: string; name: string }>;
    for (const d of depts) deptMap.set(d.id, d.name);
  }

  let remindersQueued = 0;
  let overdueQueued = 0;

  for (const pass of passes) {
    const passId = String(pass.id);
    // STRICTLY Returnable items ONLY! Non-Returnable items never receive return reminders or overdue escalations.
    const pendingRetItems = items.filter((it) => {
      if (String(it.outward_pass_id) !== passId) return false;
      const cls = String(it.movement_classification || 'returnable');
      if (cls !== 'returnable') return false;
      return Number(it.quantity_outward || 0) - Number(it.quantity_returned || 0) > 0;
    });

    if (pendingRetItems.length === 0) continue;

    const earliestDue = pendingRetItems
      .map((it) => String(it.expected_return_date || pass.expected_return_date || ''))
      .filter(Boolean)
      .sort()[0];
    if (!earliestDue) continue;

    const daysDiff = Math.floor(
      (new Date(`${earliestDue}T00:00:00Z`).getTime() - new Date(`${today}T00:00:00Z`).getTime()) /
        86_400_000
    );

    const emailItems: EmailEventItem[] = pendingRetItems.map((it) => ({
      asset_name: String(it.asset_name),
      asset_code: it.asset_code ? String(it.asset_code) : null,
      quantity: Number(it.quantity_outward || 0) - Number(it.quantity_returned || 0),
      classification: 'returnable',
      purpose: it.purpose_name ? String(it.purpose_name) : 'Returnable Outward',
      expected_return_date: String(it.expected_return_date || earliestDue),
    }));

    if (daysDiff < 0 && ovdRule.is_enabled) {
      const res = await enqueueEmailEvent(
        {
          eventKey: 'returnable_overdue',
          eventTitle: 'Overdue Returnable Assets Alert',
          relatedModule: 'outward_gate_passes',
          relatedId: passId,
          passNumber: String(pass.pass_number),
          departmentId: pass.requesting_department_id ? String(pass.requesting_department_id) : null,
          departmentName: deptMap.get(String(pass.requesting_department_id)) || 'Department',
          requesterId: pass.requested_by ? String(pass.requested_by) : null,
          vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
          destinationName: String(pass.destination_name || ''),
          statusText: `Overdue by ${Math.abs(daysDiff)} day(s)`,
          summaryMessage: `Returnable items under Gate Pass ${pass.pass_number} are past their expected return date (${earliestDue}). Please coordinate immediate inward return.`,
          items: emailItems,
          dedupeKey: `overdue:${today}:${passId}`,
        },
        { deliverImmediately: false }
      );
      if (res.queued) overdueQueued += 1;
    } else if (daysDiff >= 0 && daysDiff <= remRule.reminder_days_before && remRule.is_enabled) {
      const res = await enqueueEmailEvent(
        {
          eventKey: 'returnable_reminder',
          eventTitle: 'Upcoming Returnable Item Due Reminder',
          relatedModule: 'outward_gate_passes',
          relatedId: passId,
          passNumber: String(pass.pass_number),
          departmentId: pass.requesting_department_id ? String(pass.requesting_department_id) : null,
          departmentName: deptMap.get(String(pass.requesting_department_id)) || 'Department',
          requesterId: pass.requested_by ? String(pass.requested_by) : null,
          vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
          destinationName: String(pass.destination_name || ''),
          statusText: `Due in ${daysDiff} day(s) (${earliestDue})`,
          summaryMessage: `Reminder: Returnable items on Gate Pass ${pass.pass_number} are due back on ${earliestDue}.`,
          items: emailItems,
          dedupeKey: `reminder:${today}:${passId}`,
        },
        { deliverImmediately: false }
      );
      if (res.queued) remindersQueued += 1;
    }
  }

  return { remindersQueued, overdueQueued };
}
