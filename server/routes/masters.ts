import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { type AuthenticatedRequest, requireAuth, requirePermission } from '../auth.ts';
import { db, nowIsoIst, type SqlVal, toSqlVal, writeAuditLog, writeMasterChangeLog } from '../db.ts';
import {
  invalidateDashboardCache,
  invalidateSupaLookupCache,
  supaWriteAuditLog,
  supaWriteMasterChangeLog,
} from '../supaStore.ts';
import { getSupabaseAdmin } from '../supabaseAdmin.ts';

export const mastersRouter = Router();
mastersRouter.use(requireAuth);

let activeBundleCache: { value: Record<string, unknown[]>; expiresAt: number } | null = null;
function invalidateMastersBundleCache(table?: string): void {
  activeBundleCache = null;
  invalidateSupaLookupCache(table);
  invalidateDashboardCache();
}

interface MasterConfig {
  table: string;
  label: string;
  columns: string[];
  required: string[];
  uniqueCol: string;
  orderBy: string;
}

export const MASTER_CONFIGS: Record<string, MasterConfig> = {
  departments: {
    table: 'departments',
    label: 'Department Master',
    columns: ['code', 'name', 'head_name', 'description', 'location', 'contact_number', 'email'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  designations: {
    table: 'designations',
    label: 'Designation Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  employees: {
    table: 'employees',
    label: 'Employee Master',
    columns: ['employee_id', 'name', 'department_id', 'designation_id', 'mobile_number', 'email', 'joining_date', 'status'],
    required: ['employee_id', 'name'],
    uniqueCol: 'employee_id',
    orderBy: 'name',
  },
  employee_statuses: {
    table: 'employee_statuses',
    label: 'Employee Status Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  buildings: {
    table: 'buildings',
    label: 'Building Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  floors: {
    table: 'floors',
    label: 'Floor Master',
    columns: ['code', 'name', 'building_id', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  rooms: {
    table: 'rooms',
    label: 'Room Master',
    columns: ['code', 'name', 'floor_id', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  locations: {
    table: 'locations',
    label: 'Location Master',
    columns: ['code', 'name', 'building_id', 'floor_id', 'department_id', 'room_number', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  vendor_categories: {
    table: 'vendor_categories',
    label: 'Vendor Category Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  vendors: {
    table: 'vendors',
    label: 'Vendor Master',
    columns: [
      'code', 'name', 'vendor_type', 'contact_person', 'mobile_number', 'email',
      'address', 'gst_number', 'pan_number', 'city', 'state', 'pincode', 'vendor_category_id',
    ],
    required: ['code', 'name', 'vendor_type'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  asset_types: {
    table: 'asset_types',
    label: 'Asset Type Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  asset_categories: {
    table: 'asset_categories',
    label: 'Asset Category Master',
    columns: ['code', 'name', 'parent_category_id', 'asset_type_id', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  asset_subcategories: {
    table: 'asset_subcategories',
    label: 'Asset Subcategory Master',
    columns: ['code', 'name', 'parent_category_id', 'description'],
    required: ['code', 'name', 'parent_category_id'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  asset_conditions: {
    table: 'asset_conditions',
    label: 'Asset Condition Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  asset_statuses: {
    table: 'asset_statuses',
    label: 'Asset Status Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  inward_types: {
    table: 'inward_types',
    label: 'Inward Type Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  outward_purposes: {
    table: 'outward_purposes',
    label: 'Outward Purpose Master',
    columns: ['code', 'name', 'requires_return', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  repair_statuses: {
    table: 'repair_statuses',
    label: 'Repair Status Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  transfer_reasons: {
    table: 'transfer_reasons',
    label: 'Transfer Reason Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  rejection_reasons: {
    table: 'rejection_reasons',
    label: 'Rejection Reason Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  cancellation_reasons: {
    table: 'cancellation_reasons',
    label: 'Cancellation Reason Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  document_types: {
    table: 'document_types',
    label: 'Document Type Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  transport_types: {
    table: 'transport_types',
    label: 'Transport Type Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  measurement_units: {
    table: 'measurement_units',
    label: 'Asset Measurement Unit Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  financial_years: {
    table: 'financial_years',
    label: 'Financial Year Master',
    columns: ['code', 'name', 'start_date', 'end_date', 'is_current'],
    required: ['code', 'name', 'start_date', 'end_date'],
    uniqueCol: 'code',
    orderBy: 'code',
  },
  gate_pass_prefixes: {
    table: 'gate_pass_prefixes',
    label: 'Gate Pass Number Prefix Master',
    columns: ['module', 'prefix', 'next_sequence'],
    required: ['module', 'prefix'],
    uniqueCol: 'module',
    orderBy: 'module',
  },
  notification_types: {
    table: 'notification_types',
    label: 'Notification Type Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
  approval_statuses: {
    table: 'approval_statuses',
    label: 'Approval Status Master',
    columns: ['code', 'name', 'description'],
    required: ['code', 'name'],
    uniqueCol: 'code',
    orderBy: 'name',
  },
};

function sanitizeMasterPayload(cfg: MasterConfig, body: Record<string, unknown>, id?: string): Record<string, unknown> {
  const rec: Record<string, unknown> = id ? { id } : {};
  for (const col of cfg.columns) {
    if (body[col] !== undefined) {
      const v = body[col];
      if (col === 'requires_return' || col === 'is_current') {
        rec[col] = Boolean(v === true || v === 1 || v === '1' || v === 'true');
      } else if (col === 'next_sequence') {
        rec[col] = Number(v || 1);
      } else {
        rec[col] = v === '' ? null : v;
      }
    }
  }
  return rec;
}

// Dynamic Bundle for All Dropdowns
mastersRouter.get('/bundle', async (req, res) => {
  const includeInactive = req.query.includeInactive === 'true';
  const supa = getSupabaseAdmin();

  if (supa) {
    if (!includeInactive && activeBundleCache && activeBundleCache.expiresAt > Date.now()) {
      res.json(activeBundleCache.value);
      return;
    }

    const entries = Object.entries(MASTER_CONFIGS);
    const results = await Promise.all(
      entries.map(async ([key, cfg]) => {
        let q = supa.from(cfg.table).select('*').order(cfg.orderBy, { ascending: true });
        if (!includeInactive) q = q.eq('is_active', true);
        const { data } = await q;
        return [key, data || []] as const;
      })
    );
    const bundle: Record<string, unknown[]> = Object.fromEntries(results);
    const { data: roles } = await supa
      .from('roles')
      .select('id, code, name, description, is_active')
      .eq('is_active', true)
      .order('name', { ascending: true });
    bundle.roles = roles || [];
    if (!includeInactive) {
      activeBundleCache = { value: bundle, expiresAt: Date.now() + 30_000 };
    }
    res.json(bundle);
    return;
  }

  const where = includeInactive ? '' : 'WHERE is_active = 1';
  const bundle: Record<string, unknown[]> = {};
  for (const [key, cfg] of Object.entries(MASTER_CONFIGS)) {
    bundle[key] = db.prepare(`SELECT * FROM ${cfg.table} ${where} ORDER BY ${cfg.orderBy}`).all();
  }
  bundle.roles = db.prepare('SELECT id, code, name, description, is_active FROM roles WHERE is_active = 1 ORDER BY name').all();
  res.json(bundle);
});

mastersRouter.get('/history/logs', requirePermission('masters', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data } = await supa
      .from('master_change_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(300);
    res.json({ logs: data || [] });
    return;
  }

  const logs = db
    .prepare('SELECT * FROM master_change_logs ORDER BY created_at DESC LIMIT 300')
    .all();
  res.json({ logs });
});

mastersRouter.get('/:masterKey', async (req, res) => {
  const cfg = MASTER_CONFIGS[req.params.masterKey];
  if (!cfg) {
    res.status(404).json({ error: 'Unknown master table.' });
    return;
  }
  const activeOnly = req.query.activeOnly === 'true';

  const supa = getSupabaseAdmin();
  if (supa) {
    let q = supa.from(cfg.table).select('*').order(cfg.orderBy, { ascending: true });
    if (activeOnly) q = q.eq('is_active', true);
    const { data, error } = await q;
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ items: data || [], label: cfg.label });
    return;
  }

  const rows = db
    .prepare(`SELECT * FROM ${cfg.table} ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY ${cfg.orderBy}`)
    .all();
  res.json({ items: rows, label: cfg.label });
});

mastersRouter.post('/:masterKey', requirePermission('masters', 'create'), async (req: AuthenticatedRequest, res) => {
  const cfg = MASTER_CONFIGS[req.params.masterKey];
  if (!cfg) {
    res.status(404).json({ error: 'Unknown master table.' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  for (const reqCol of cfg.required) {
    if (body[reqCol] === undefined || body[reqCol] === null || String(body[reqCol]).trim() === '') {
      res.status(400).json({ error: `Field '${reqCol}' is required.` });
      return;
    }
  }

  const id = crypto.randomUUID();
  const supa = getSupabaseAdmin();
  if (supa) {
    const payload = sanitizeMasterPayload(cfg, body, id);
    let { data: created, error } = await supa.from(cfg.table).insert(payload).select('*').single();
    if (error && error.message.includes('description') && 'description' in payload) {
      const { description: _d, ...withoutDesc } = payload;
      const retry = await supa.from(cfg.table).insert(withoutDesc).select('*').single();
      created = retry.data;
      error = retry.error;
    }
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    await Promise.all([
      supaWriteMasterChangeLog(supa, {
        masterTable: cfg.table,
        recordId: id,
        action: 'CREATED',
        changedBy: req.user!.id,
        changedByUsername: req.user!.username,
        newValue: created,
      }),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'MASTER_CREATED',
        module: cfg.label,
        recordId: id,
        newValue: created,
        ipAddress: req.ip,
      }),
    ]);
    invalidateMastersBundleCache(cfg.table);
    res.status(201).json({ item: created });
    return;
  }

  const cols = ['id', ...cfg.columns.filter((c) => body[c] !== undefined)];
  const vals: SqlVal[] = [id, ...cfg.columns.filter((c) => body[c] !== undefined).map((c) => toSqlVal(body[c]))];
  const placeholders = cols.map(() => '?').join(', ');
  try {
    db.prepare(`INSERT INTO ${cfg.table} (${cols.join(', ')}) VALUES (${placeholders})`).run(...vals);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create master record.' });
    return;
  }

  const created = db.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(id);
  writeMasterChangeLog({
    masterTable: cfg.table,
    recordId: id,
    action: 'CREATED',
    changedBy: req.user!.id,
    changedByUsername: req.user!.username,
    newValue: created,
  });
  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'MASTER_CREATED',
    module: cfg.label,
    recordId: id,
    newValue: created,
    ipAddress: req.ip,
  });

  res.status(201).json({ item: created });
});

mastersRouter.put('/:masterKey/:id', requirePermission('masters', 'edit'), async (req: AuthenticatedRequest, res) => {
  const cfg = MASTER_CONFIGS[req.params.masterKey];
  if (!cfg) {
    res.status(404).json({ error: 'Unknown master table.' });
    return;
  }
  const { id } = req.params;
  const body = (req.body || {}) as Record<string, unknown>;

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: previous } = await supa.from(cfg.table).select('*').eq('id', id).maybeSingle();
    if (!previous) {
      res.status(404).json({ error: 'Master record not found.' });
      return;
    }
    const patch = sanitizeMasterPayload(cfg, body);
    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: 'No fields provided for update.' });
      return;
    }
    if (['departments', 'designations', 'employees', 'locations', 'vendors', 'asset_categories', 'asset_subcategories'].includes(cfg.table)) {
      patch.updated_at = nowIsoIst();
    }

    let { data: updated, error } = await supa.from(cfg.table).update(patch).eq('id', id).select('*').single();
    if (error && error.message.includes('description') && 'description' in patch) {
      const { description: _d, ...withoutDesc } = patch;
      const retry = await supa.from(cfg.table).update(withoutDesc).eq('id', id).select('*').single();
      updated = retry.data;
      error = retry.error;
    }
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    await Promise.all([
      supaWriteMasterChangeLog(supa, {
        masterTable: cfg.table,
        recordId: id,
        action: 'UPDATED',
        changedBy: req.user!.id,
        changedByUsername: req.user!.username,
        previousValue: previous,
        newValue: updated,
      }),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'MASTER_UPDATED',
        module: cfg.label,
        recordId: id,
        previousValue: previous,
        newValue: updated,
        ipAddress: req.ip,
      }),
    ]);
    invalidateMastersBundleCache(cfg.table);
    res.json({ item: updated });
    return;
  }

  const previous = db.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(id);
  if (!previous) {
    res.status(404).json({ error: 'Master record not found.' });
    return;
  }

  const updates: string[] = [];
  const params: SqlVal[] = [];
  for (const col of cfg.columns) {
    if (body[col] !== undefined) {
      updates.push(`${col} = ?`);
      params.push(toSqlVal(body[col]));
    }
  }
  if (updates.length === 0) {
    res.status(400).json({ error: 'No fields provided for update.' });
    return;
  }
  if (['departments', 'designations', 'employees', 'locations', 'vendors', 'asset_categories', 'asset_subcategories'].includes(cfg.table)) {
    updates.push('updated_at = ?');
    params.push(nowIsoIst());
  }
  params.push(id);

  try {
    db.prepare(`UPDATE ${cfg.table} SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update master.' });
    return;
  }

  const updated = db.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(id);
  writeMasterChangeLog({
    masterTable: cfg.table,
    recordId: id,
    action: 'UPDATED',
    changedBy: req.user!.id,
    changedByUsername: req.user!.username,
    previousValue: previous,
    newValue: updated,
  });
  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'MASTER_UPDATED',
    module: cfg.label,
    recordId: id,
    previousValue: previous,
    newValue: updated,
    ipAddress: req.ip,
  });

  res.json({ item: updated });
});

mastersRouter.patch('/:masterKey/:id/status', requirePermission('masters', 'edit'), async (req: AuthenticatedRequest, res) => {
  const cfg = MASTER_CONFIGS[req.params.masterKey];
  if (!cfg) {
    res.status(404).json({ error: 'Unknown master table.' });
    return;
  }
  const parsed = z.object({ is_active: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'is_active boolean is required.' });
    return;
  }
  const { id } = req.params;
  const actionLabel = parsed.data.is_active ? 'ACTIVATED' : 'DEACTIVATED';

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: previous } = await supa.from(cfg.table).select('*').eq('id', id).maybeSingle();
    if (!previous) {
      res.status(404).json({ error: 'Master record not found.' });
      return;
    }
    const { data: updated, error } = await supa
      .from(cfg.table)
      .update({ is_active: parsed.data.is_active })
      .eq('id', id)
      .select('*')
      .single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    await Promise.all([
      supaWriteMasterChangeLog(supa, {
        masterTable: cfg.table,
        recordId: id,
        action: actionLabel,
        changedBy: req.user!.id,
        changedByUsername: req.user!.username,
        previousValue: previous,
        newValue: updated,
      }),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: `MASTER_${actionLabel}`,
        module: cfg.label,
        recordId: id,
        previousValue: previous,
        newValue: updated,
        ipAddress: req.ip,
      }),
    ]);
    invalidateMastersBundleCache(cfg.table);
    res.json({ item: updated });
    return;
  }

  const previous = db.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(id);
  if (!previous) {
    res.status(404).json({ error: 'Master record not found.' });
    return;
  }

  db.prepare(`UPDATE ${cfg.table} SET is_active = ? WHERE id = ?`).run(parsed.data.is_active ? 1 : 0, id);
  const updated = db.prepare(`SELECT * FROM ${cfg.table} WHERE id = ?`).get(id);

  writeMasterChangeLog({
    masterTable: cfg.table,
    recordId: id,
    action: actionLabel,
    changedBy: req.user!.id,
    changedByUsername: req.user!.username,
    previousValue: previous,
    newValue: updated,
  });
  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: `MASTER_${actionLabel}`,
    module: cfg.label,
    recordId: id,
    previousValue: previous,
    newValue: updated,
    ipAddress: req.ip,
  });

  res.json({ item: updated });
});

mastersRouter.post('/:masterKey/import', requirePermission('masters', 'create'), async (req: AuthenticatedRequest, res) => {
  const cfg = MASTER_CONFIGS[req.params.masterKey];
  if (!cfg) {
    res.status(404).json({ error: 'Unknown master table.' });
    return;
  }
  const rows = Array.isArray(req.body?.rows) ? (req.body.rows as Record<string, unknown>[]) : [];
  if (rows.length === 0) {
    res.status(400).json({ error: 'No rows provided for import.' });
    return;
  }

  let inserted = 0;
  const errors: string[] = [];

  const supa = getSupabaseAdmin();
  if (supa) {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const missing = cfg.required.filter((col) => !r[col] || String(r[col]).trim() === '');
      if (missing.length > 0) {
        errors.push(`Row ${i + 1}: missing ${missing.join(', ')}`);
        continue;
      }
      const id = crypto.randomUUID();
      const payload = sanitizeMasterPayload(cfg, r, id);
      const { error } = await supa.from(cfg.table).insert(payload);
      if (error) {
        errors.push(`Row ${i + 1}: ${error.message}`);
      } else {
        inserted++;
      }
    }
    await supaWriteMasterChangeLog(supa, {
      masterTable: cfg.table,
      recordId: 'BULK_IMPORT',
      action: 'BULK_IMPORT',
      changedBy: req.user!.id,
      changedByUsername: req.user!.username,
      newValue: { inserted, skipped: errors.length },
    });
    invalidateMastersBundleCache(cfg.table);
    res.json({ inserted, errors });
    return;
  }

  db.exec('BEGIN');
  try {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const missing = cfg.required.filter((col) => !r[col] || String(r[col]).trim() === '');
      if (missing.length > 0) {
        errors.push(`Row ${i + 1}: missing ${missing.join(', ')}`);
        continue;
      }
      const id = crypto.randomUUID();
      const cols = ['id', ...cfg.columns.filter((c) => r[c] !== undefined && r[c] !== '')];
      const vals: SqlVal[] = [id, ...cfg.columns.filter((c) => r[c] !== undefined && r[c] !== '').map((c) => toSqlVal(r[c]))];
      try {
        db.prepare(`INSERT INTO ${cfg.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...vals);
        inserted++;
      } catch (e) {
        errors.push(`Row ${i + 1}: ${e instanceof Error ? e.message : 'duplicate or invalid value'}`);
      }
    }
    writeMasterChangeLog({
      masterTable: cfg.table,
      recordId: 'BULK_IMPORT',
      action: 'BULK_IMPORT',
      changedBy: req.user!.id,
      changedByUsername: req.user!.username,
      newValue: { inserted, skipped: errors.length },
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Import failed.' });
    return;
  }

  res.json({ inserted, errors });
});
