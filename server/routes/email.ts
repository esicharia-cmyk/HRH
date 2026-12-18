import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import { hasPermission, requireAuth, type AuthenticatedRequest } from '../auth.ts';
import { db, nowIsoIst } from '../db.ts';
import {
  createConfiguredTransport,
  encryptSmtpPassword,
  getRawSmtpConfig,
  insertEmailLog,
  NodemailerEmailTransport,
  processEmailQueue,
  runScheduledReturnableReminders,
  type SecureMode,
} from '../emailService.ts';
import { getSupabaseAdmin } from '../supabaseAdmin.ts';

export const emailRouter = Router();

function requireEmailAdmin(req: AuthenticatedRequest, res: Response, next: () => void): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.role_code === 'SUPER_ADMIN' || hasPermission(req.user, 'settings', 'configure')) {
    next();
    return;
  }
  res.status(403).json({ error: 'Only Super Administrator can configure SMTP settings, templates, and email logs.' });
}

function verifyCronSecret(reqHeaderAuth?: string, reqHeaderCron?: string): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const candidate = reqHeaderCron || (reqHeaderAuth?.startsWith('Bearer ') ? reqHeaderAuth.slice(7).trim() : '');
  if (!candidate) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

emailRouter.all('/cron', async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  if (!verifyCronSecret(req.headers.authorization, req.headers['x-cron-secret'] as string | undefined)) {
    res.status(401).json({ error: 'Unauthorized cron invocation.' });
    return;
  }
  const reminders = await runScheduledReturnableReminders();
  const queueResult = await processEmailQueue(50);
  res.json({ ok: true, reminders, queue: queueResult });
});

emailRouter.use(requireAuth);

emailRouter.get('/smtp-config', requireEmailAdmin, async (_req, res) => {
  const cfg = await getRawSmtpConfig();
  if (!cfg) {
    res.json({
      config: {
        provider: 'smtp',
        host: '',
        port: 587,
        secure_mode: 'TLS',
        username: '',
        has_password: false,
        from_email: '',
        from_name: 'HAM-GPMS — Haria L G Rotary Hospital',
        reply_to_email: '',
        is_active: false,
        last_tested_at: null,
        last_test_status: null,
        last_test_error: null,
        encryption_key_configured: Boolean(process.env.SMTP_ENCRYPTION_KEY && process.env.SMTP_ENCRYPTION_KEY.length >= 8),
      },
    });
    return;
  }
  res.json({
    config: {
      id: cfg.id,
      provider: cfg.provider,
      host: cfg.host,
      port: cfg.port,
      secure_mode: cfg.secure_mode,
      username: cfg.username,
      has_password: Boolean(cfg.encrypted_password),
      from_email: cfg.from_email,
      from_name: cfg.from_name,
      reply_to_email: cfg.reply_to_email || '',
      is_active: cfg.is_active,
      last_tested_at: cfg.last_tested_at,
      last_test_status: cfg.last_test_status,
      last_test_error: cfg.last_test_error,
      encryption_key_configured: Boolean(process.env.SMTP_ENCRYPTION_KEY && process.env.SMTP_ENCRYPTION_KEY.length >= 8),
    },
  });
});

emailRouter.put('/smtp-config', requireEmailAdmin, async (req: AuthenticatedRequest, res) => {
  try {
    const body = (req.body || {}) as {
      provider?: string;
      host?: string;
      port?: number;
      secure_mode?: SecureMode;
      username?: string;
      password?: string;
      from_email?: string;
      from_name?: string;
      reply_to_email?: string;
      is_active?: boolean;
    };

    const host = String(body.host || '').trim();
    const port = Number(body.port || 587);
    const secureMode = (['SSL', 'TLS', 'STARTTLS', 'NONE'].includes(String(body.secure_mode))
      ? body.secure_mode
      : 'TLS') as SecureMode;
    const username = String(body.username || '').trim();
    const fromEmail = String(body.from_email || '').trim();
    const fromName = String(body.from_name || 'HAM-GPMS — Haria L G Rotary Hospital').trim();
    const replyTo = String(body.reply_to_email || '').trim() || null;
    const provider = String(body.provider || 'smtp').trim();
    const isActive = Boolean(body.is_active);

    if (!host || !fromEmail) {
      res.status(400).json({ error: 'SMTP Host and From Email are required.' });
      return;
    }
    if (!Number.isFinite(port) || port < 1 || port > 65535) {
      res.status(400).json({ error: 'SMTP Port must be between 1 and 65535.' });
      return;
    }

    const existing = await getRawSmtpConfig();
    let enc = {
      encrypted_password: existing?.encrypted_password ?? null,
      encryption_iv: existing?.encryption_iv ?? null,
      encryption_tag: existing?.encryption_tag ?? null,
    };

    if (body.password && body.password.trim().length > 0) {
      enc = encryptSmtpPassword(body.password);
    }

    const now = nowIsoIst();
    const supa = getSupabaseAdmin();
    if (supa) {
      if (existing?.id) {
        const { error } = await supa
          .from('smtp_settings')
          .update({
            provider,
            host,
            port,
            secure_mode: secureMode,
            username,
            encrypted_password: enc.encrypted_password,
            encryption_iv: enc.encryption_iv,
            encryption_tag: enc.encryption_tag,
            from_email: fromEmail,
            from_name: fromName,
            reply_to_email: replyTo,
            is_active: isActive,
            updated_by: req.user?.id ?? null,
            updated_at: now,
          })
          .eq('id', existing.id);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await supa.from('smtp_settings').insert({
          id: crypto.randomUUID(),
          provider,
          host,
          port,
          secure_mode: secureMode,
          username,
          encrypted_password: enc.encrypted_password,
          encryption_iv: enc.encryption_iv,
          encryption_tag: enc.encryption_tag,
          from_email: fromEmail,
          from_name: fromName,
          reply_to_email: replyTo,
          is_active: isActive,
          updated_by: req.user?.id ?? null,
        });
        if (error) throw new Error(error.message);
      }
    } else {
      if (existing?.id) {
        db.prepare(
          `UPDATE smtp_settings
           SET provider=?, host=?, port=?, secure_mode=?, username=?,
               encrypted_password=?, encryption_iv=?, encryption_tag=?,
               from_email=?, from_name=?, reply_to_email=?, is_active=?, updated_by=?, updated_at=?
           WHERE id=?`
        ).run(
          provider,
          host,
          port,
          secureMode,
          username,
          enc.encrypted_password,
          enc.encryption_iv,
          enc.encryption_tag,
          fromEmail,
          fromName,
          replyTo,
          isActive ? 1 : 0,
          req.user?.id ?? null,
          now,
          existing.id
        );
      } else {
        db.prepare(
          `INSERT INTO smtp_settings (
            id, provider, host, port, secure_mode, username,
            encrypted_password, encryption_iv, encryption_tag,
            from_email, from_name, reply_to_email, is_active, updated_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          provider,
          host,
          port,
          secureMode,
          username,
          enc.encrypted_password,
          enc.encryption_iv,
          enc.encryption_tag,
          fromEmail,
          fromName,
          replyTo,
          isActive ? 1 : 0,
          req.user?.id ?? null,
          now,
          now
        );
      }
    }

    res.json({ ok: true, message: 'SMTP settings saved securely.' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save SMTP settings.' });
  }
});

emailRouter.post('/smtp-test-connection', requireEmailAdmin, async (req: AuthenticatedRequest, res) => {
  const existing = await getRawSmtpConfig();
  const body = (req.body || {}) as {
    host?: string;
    port?: number;
    secure_mode?: SecureMode;
    username?: string;
    password?: string;
  };

  try {
    let transport: NodemailerEmailTransport;
    if (body.host) {
      transport = new NodemailerEmailTransport({
        host: String(body.host).trim(),
        port: Number(body.port || 587),
        secure_mode: (body.secure_mode || 'TLS') as SecureMode,
        username: String(body.username || '').trim(),
        password: body.password || '',
      });
    } else {
      const built = await createConfiguredTransport();
      transport = built.transport;
    }

    await transport.verify();
    const now = nowIsoIst();
    if (existing?.id) {
      const supa = getSupabaseAdmin();
      if (supa) {
        await supa
          .from('smtp_settings')
          .update({ last_tested_at: now, last_test_status: 'Connected', last_test_error: null, updated_at: now })
          .eq('id', existing.id);
      } else {
        db.prepare(
          "UPDATE smtp_settings SET last_tested_at=?, last_test_status='Connected', last_test_error=NULL, updated_at=? WHERE id=?"
        ).run(now, now, existing.id);
      }
    }
    res.json({ ok: true, message: 'SMTP handshake verified successfully.' });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'SMTP connection failed.';
    const now = nowIsoIst();
    if (existing?.id) {
      const supa = getSupabaseAdmin();
      if (supa) {
        await supa
          .from('smtp_settings')
          .update({ last_tested_at: now, last_test_status: 'Failed', last_test_error: msg, updated_at: now })
          .eq('id', existing.id);
      } else {
        db.prepare(
          "UPDATE smtp_settings SET last_tested_at=?, last_test_status='Failed', last_test_error=?, updated_at=? WHERE id=?"
        ).run(now, msg, now, existing.id);
      }
    }
    res.status(400).json({ error: msg });
  }
});

emailRouter.post('/smtp-send-test', requireEmailAdmin, async (req: AuthenticatedRequest, res) => {
  const { to_email } = (req.body || {}) as { to_email?: string };
  const target = String(to_email || req.user?.email || '').trim();
  if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
    res.status(400).json({ error: 'Valid recipient email address is required.' });
    return;
  }

  let cfgHost = '';
  let cfgPort = 0;
  try {
    const { config, transport } = await createConfiguredTransport();
    cfgHost = config.host;
    cfgPort = config.port;
    const fromHeader = config.from_name
      ? `"${config.from_name.replace(/"/g, '')}" <${config.from_email || config.username}>`
      : config.from_email || config.username;

    const subject = '[HAM-GPMS] SMTP Configuration Verification Email';
    const result = await transport.sendMail({
      from: fromHeader,
      to: [target],
      replyTo: config.reply_to_email || undefined,
      subject,
      html: `<div style="font-family:Segoe UI,Arial,sans-serif;padding:20px;border:1px solid #E2E8F0;border-radius:8px;max-width:560px;">
        <h2 style="margin:0 0 8px;color:#0F2342;">HAM-GPMS SMTP Test Passed</h2>
        <p style="font-size:13px;color:#334155;">Haria L G Rotary Hospital Asset &amp; Gate Pass Management System successfully connected to <strong>${config.host}:${config.port}</strong> (${config.secure_mode}).</p>
        <p style="font-size:12px;color:#64748B;">Tested by: ${req.user?.employee_name} (${req.user?.username})</p>
      </div>`,
      text: `HAM-GPMS SMTP Test Passed. Server: ${config.host}:${config.port} (${config.secure_mode}). Tested by ${req.user?.employee_name}.`,
    });

    await insertEmailLog({
      event_key: 'smtp_test',
      related_module: 'system_settings',
      recipient_emails: [target],
      subject,
      smtp_host: cfgHost,
      smtp_port: cfgPort,
      status: 'Test',
      smtp_message_id: result.messageId,
      smtp_response: result.response,
      accepted_recipients: result.accepted,
      rejected_recipients: result.rejected,
      triggered_by: req.user?.id ?? null,
    });

    res.json({ ok: true, result });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Test email delivery failed.';
    await insertEmailLog({
      event_key: 'smtp_test',
      related_module: 'system_settings',
      recipient_emails: [target],
      subject: '[HAM-GPMS] SMTP Configuration Verification Email',
      smtp_host: cfgHost || null,
      smtp_port: cfgPort || null,
      status: 'Failed',
      error_message: msg,
      triggered_by: req.user?.id ?? null,
    });
    res.status(400).json({ error: msg });
  }
});

emailRouter.get('/rules', requireEmailAdmin, async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data, error } = await supa.from('email_notification_rules').select('*').order('event_key');
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ rules: data || [] });
    return;
  }
  const rows = db.prepare('SELECT * FROM email_notification_rules ORDER BY event_key').all() as Array<
    Record<string, unknown>
  >;
  res.json({
    rules: rows.map((r) => ({
      ...r,
      is_enabled: Number(r.is_enabled) === 1,
      recipient_roles: (() => {
        try {
          return JSON.parse(String(r.recipient_roles || '[]'));
        } catch {
          return [];
        }
      })(),
      notify_requester: Number(r.notify_requester) === 1,
      notify_department_hod: Number(r.notify_department_hod) === 1,
      notify_biomedical: Number(r.notify_biomedical) === 1,
      notify_it: Number(r.notify_it) === 1,
      notify_admin: Number(r.notify_admin) === 1,
      notify_security: Number(r.notify_security) === 1,
      notify_accounts: Number(r.notify_accounts) === 1,
      notify_vendor: Number(r.notify_vendor) === 1,
    })),
  });
});

emailRouter.put('/rules/:eventKey', requireEmailAdmin, async (req, res) => {
  const { eventKey } = req.params;
  const b = (req.body || {}) as Record<string, unknown>;
  const now = nowIsoIst();
  const rolesArr = Array.isArray(b.recipient_roles) ? b.recipient_roles.map(String) : [];

  const supa = getSupabaseAdmin();
  if (supa) {
    const { error } = await supa
      .from('email_notification_rules')
      .update({
        is_enabled: Boolean(b.is_enabled),
        recipient_roles: rolesArr,
        recipient_emails: String(b.recipient_emails || ''),
        notify_requester: Boolean(b.notify_requester),
        notify_department_hod: Boolean(b.notify_department_hod),
        notify_biomedical: Boolean(b.notify_biomedical),
        notify_it: Boolean(b.notify_it),
        notify_admin: Boolean(b.notify_admin),
        notify_security: Boolean(b.notify_security),
        notify_accounts: Boolean(b.notify_accounts),
        notify_vendor: Boolean(b.notify_vendor),
        reminder_days_before: Number(b.reminder_days_before ?? 2),
        overdue_escalation_days: Number(b.overdue_escalation_days ?? 1),
        updated_at: now,
      })
      .eq('event_key', eventKey);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
    return;
  }

  db.prepare(
    `UPDATE email_notification_rules
     SET is_enabled=?, recipient_roles=?, recipient_emails=?, notify_requester=?,
         notify_department_hod=?, notify_biomedical=?, notify_it=?, notify_admin=?,
         notify_security=?, notify_accounts=?, notify_vendor=?,
         reminder_days_before=?, overdue_escalation_days=?, updated_at=?
     WHERE event_key=?`
  ).run(
    b.is_enabled ? 1 : 0,
    JSON.stringify(rolesArr),
    String(b.recipient_emails || ''),
    b.notify_requester ? 1 : 0,
    b.notify_department_hod ? 1 : 0,
    b.notify_biomedical ? 1 : 0,
    b.notify_it ? 1 : 0,
    b.notify_admin ? 1 : 0,
    b.notify_security ? 1 : 0,
    b.notify_accounts ? 1 : 0,
    b.notify_vendor ? 1 : 0,
    Number(b.reminder_days_before ?? 2),
    Number(b.overdue_escalation_days ?? 1),
    now,
    eventKey
  );
  res.json({ ok: true });
});

emailRouter.get('/templates', requireEmailAdmin, async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data, error } = await supa.from('email_templates').select('*').order('event_key');
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ templates: data || [] });
    return;
  }
  const rows = db.prepare('SELECT * FROM email_templates ORDER BY event_key').all() as Array<
    Record<string, unknown>
  >;
  res.json({
    templates: rows.map((r) => ({ ...r, is_active: Number(r.is_active) === 1 })),
  });
});

emailRouter.put('/templates/:templateKey', requireEmailAdmin, async (req: AuthenticatedRequest, res) => {
  const { templateKey } = req.params;
  const { subject_template, body_html_template, body_text_template, is_active } = (req.body || {}) as {
    subject_template?: string;
    body_html_template?: string;
    body_text_template?: string;
    is_active?: boolean;
  };
  if (!subject_template || !body_html_template || !body_text_template) {
    res.status(400).json({ error: 'Subject, HTML body, and Text body templates are required.' });
    return;
  }
  const now = nowIsoIst();
  const supa = getSupabaseAdmin();
  if (supa) {
    const { error } = await supa
      .from('email_templates')
      .update({
        subject_template,
        body_html_template,
        body_text_template,
        is_active: is_active !== undefined ? Boolean(is_active) : true,
        updated_by: req.user?.id ?? null,
        updated_at: now,
      })
      .eq('template_key', templateKey);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
    return;
  }

  db.prepare(
    `UPDATE email_templates
     SET subject_template=?, body_html_template=?, body_text_template=?, is_active=?, updated_by=?, updated_at=?
     WHERE template_key=?`
  ).run(
    subject_template,
    body_html_template,
    body_text_template,
    is_active !== undefined ? (is_active ? 1 : 0) : 1,
    req.user?.id ?? null,
    now,
    templateKey
  );
  res.json({ ok: true });
});

emailRouter.get('/logs', requireEmailAdmin, async (req, res) => {
  const statusFilter = req.query.status ? String(req.query.status) : '';
  const supa = getSupabaseAdmin();
  if (supa) {
    let q = supa.from('email_logs').select('*').order('created_at', { ascending: false }).limit(200);
    if (statusFilter) q = q.eq('status', statusFilter);
    const [{ data: logs, error }, { data: queue }] = await Promise.all([
      q,
      supa.from('email_queue').select('id, event_key, status, attempt_count, max_attempts, last_error, created_at').order('created_at', { ascending: false }).limit(100),
    ]);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ logs: logs || [], queue: queue || [] });
    return;
  }

  const logs = statusFilter
    ? (db.prepare('SELECT * FROM email_logs WHERE status = ? ORDER BY created_at DESC LIMIT 200').all(statusFilter) as Array<Record<string, unknown>>)
    : (db.prepare('SELECT * FROM email_logs ORDER BY created_at DESC LIMIT 200').all() as Array<Record<string, unknown>>);
  const queue = db
    .prepare('SELECT id, event_key, status, attempt_count, max_attempts, last_error, created_at FROM email_queue ORDER BY created_at DESC LIMIT 100')
    .all();

  res.json({
    logs: logs.map((l) => ({
      ...l,
      recipient_emails: (() => {
        try {
          return JSON.parse(String(l.recipient_emails || '[]'));
        } catch {
          return [];
        }
      })(),
      accepted_recipients: (() => {
        try {
          return JSON.parse(String(l.accepted_recipients || '[]'));
        } catch {
          return [];
        }
      })(),
      rejected_recipients: (() => {
        try {
          return JSON.parse(String(l.rejected_recipients || '[]'));
        } catch {
          return [];
        }
      })(),
    })),
    queue,
  });
});

emailRouter.post('/logs/:id/retry', requireEmailAdmin, async (req, res) => {
  const { id } = req.params;
  const now = nowIsoIst();
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: logRow } = await supa.from('email_logs').select('queue_id').eq('id', id).maybeSingle();
    if (!logRow?.queue_id) {
      res.status(404).json({ error: 'No retryable outbox entry linked to this log.' });
      return;
    }
    await supa
      .from('email_queue')
      .update({ status: 'Pending', attempt_count: 0, next_retry_at: now, last_error: null, updated_at: now })
      .eq('id', logRow.queue_id);
  } else {
    const logRow = db.prepare('SELECT queue_id FROM email_logs WHERE id = ?').get(id) as
      | { queue_id: string | null }
      | undefined;
    if (!logRow?.queue_id) {
      res.status(404).json({ error: 'No retryable outbox entry linked to this log.' });
      return;
    }
    db.prepare(
      "UPDATE email_queue SET status='Pending', attempt_count=0, next_retry_at=?, last_error=NULL, updated_at=? WHERE id=?"
    ).run(now, now, logRow.queue_id);
  }

  const result = await processEmailQueue(5);
  res.json({ ok: true, result });
});

emailRouter.post('/process-queue', requireEmailAdmin, async (req, res) => {
  const runReminders = Boolean((req.body || {}).run_reminders);
  const reminders = runReminders ? await runScheduledReturnableReminders() : null;
  const queueResult = await processEmailQueue(50);
  res.json({ ok: true, reminders, queue: queueResult });
});
