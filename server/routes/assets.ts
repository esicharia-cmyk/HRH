import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { type AuthenticatedRequest, requireAuth, requirePermission } from '../auth.ts';
import { db, nowIsoIst, type SqlVal, todayDateIst, toSqlVal, UPLOADS_ROOT, writeAuditLog } from '../db.ts';
import {
  indexBy,
  invalidateDashboardCache,
  postgrestQuote,
  supaCachedSelect,
  supaWriteAuditLog,
} from '../supaStore.ts';
import { getSupabaseAdmin } from '../supabaseAdmin.ts';

export const assetsRouter = Router();
assetsRouter.use(requireAuth);

const ALLOWED_BUCKETS = new Set([
  'asset-images',
  'purchase-invoices',
  'inward-documents',
  'outward-documents',
  'repair-documents',
  'vendor-quotations',
  'gate-pass-pdfs',
  'verification-documents',
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function getAssetLookupMaps(supa: NonNullable<ReturnType<typeof getSupabaseAdmin>>) {
  const [cats, subs, types, depts, locs, vendors, emps, conds, stats] = await Promise.all([
    supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name', 30_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'asset_subcategories', 'id, name', 30_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'asset_types', 'id, name', 60_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 30_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'employees', 'id, name, employee_id', 30_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'asset_conditions', 'id, name', 60_000),
    supaCachedSelect<Record<string, unknown>>(supa, 'asset_statuses', 'id, name', 60_000),
  ]);
  return {
    catM: indexBy(cats),
    subM: indexBy(subs),
    typeM: indexBy(types),
    deptM: indexBy(depts),
    locM: indexBy(locs),
    vndM: indexBy(vendors),
    empM: indexBy(emps),
    condM: indexBy(conds),
    statM: indexBy(stats),
  };
}

function enrichAssetRow(
  a: Record<string, unknown>,
  maps: Awaited<ReturnType<typeof getAssetLookupMaps>>
): Record<string, unknown> {
  return {
    ...a,
    category_name: maps.catM.get(String(a.category_id))?.name ?? null,
    subcategory_name: a.subcategory_id ? maps.subM.get(String(a.subcategory_id))?.name ?? null : null,
    asset_type_name: maps.typeM.get(String(a.asset_type_id))?.name ?? null,
    department_name: maps.deptM.get(String(a.current_department_id))?.name ?? null,
    location_name: a.current_location_id ? maps.locM.get(String(a.current_location_id))?.name ?? null : null,
    vendor_name: a.vendor_id ? maps.vndM.get(String(a.vendor_id))?.name ?? null : null,
    assigned_employee_name: a.assigned_employee_id ? maps.empM.get(String(a.assigned_employee_id))?.name ?? null : null,
    condition_name: maps.condM.get(String(a.condition_id))?.name ?? null,
    status_name: maps.statM.get(String(a.status_id))?.name ?? null,
  };
}

assetsRouter.get('/', requirePermission('assets', 'view'), async (req, res) => {
  const { search = '', department_id = '', category_id = '', asset_type_id = '', status_id = '' } = req.query as Record<
    string,
    string
  >;

  const supa = getSupabaseAdmin();
  if (supa) {
    let q = supa.from('assets').select('*').order('created_at', { ascending: false });
    if (department_id) q = q.eq('current_department_id', department_id);
    if (category_id) q = q.eq('category_id', category_id);
    if (asset_type_id) q = q.eq('asset_type_id', asset_type_id);
    if (status_id) q = q.eq('status_id', status_id);
    if (search.trim()) {
      const pattern = postgrestQuote(`%${search.trim()}%`);
      q = q.or(
        `asset_code.ilike.${pattern},asset_name.ilike.${pattern},asset_uid.ilike.${pattern},serial_number.ilike.${pattern},manufacturer.ilike.${pattern}`
      );
    }

    const [{ data: assetRows, error }, maps] = await Promise.all([q, getAssetLookupMaps(supa)]);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    const rows = ((assetRows || []) as Array<Record<string, unknown>>).map((a) => enrichAssetRow(a, maps));
    res.json({ assets: rows });
    return;
  }

  const where: string[] = ['1=1'];
  const params: SqlVal[] = [];

  if (search.trim()) {
    const q = `%${search.trim().toLowerCase()}%`;
    where.push(
      '(lower(a.asset_code) LIKE ? OR lower(a.asset_name) LIKE ? OR lower(a.asset_uid) LIKE ? OR lower(COALESCE(a.serial_number, \'\')) LIKE ? OR lower(COALESCE(a.manufacturer, \'\')) LIKE ?)'
    );
    params.push(q, q, q, q, q);
  }
  if (department_id) {
    where.push('a.current_department_id = ?');
    params.push(department_id);
  }
  if (category_id) {
    where.push('a.category_id = ?');
    params.push(category_id);
  }
  if (asset_type_id) {
    where.push('a.asset_type_id = ?');
    params.push(asset_type_id);
  }
  if (status_id) {
    where.push('a.status_id = ?');
    params.push(status_id);
  }

  const rows = db
    .prepare(
      `SELECT a.*,
              ac.name AS category_name,
              sub.name AS subcategory_name,
              atp.name AS asset_type_name,
              d.name AS department_name,
              l.name AS location_name,
              v.name AS vendor_name,
              e.name AS assigned_employee_name,
              cond.name AS condition_name,
              st.name AS status_name
       FROM assets a
       LEFT JOIN asset_categories ac ON ac.id = a.category_id
       LEFT JOIN asset_subcategories sub ON sub.id = a.subcategory_id
       LEFT JOIN asset_types atp ON atp.id = a.asset_type_id
       LEFT JOIN departments d ON d.id = a.current_department_id
       LEFT JOIN locations l ON l.id = a.current_location_id
       LEFT JOIN vendors v ON v.id = a.vendor_id
       LEFT JOIN employees e ON e.id = a.assigned_employee_id
       LEFT JOIN asset_conditions cond ON cond.id = a.condition_id
       LEFT JOIN asset_statuses st ON st.id = a.status_id
       WHERE ${where.join(' AND ')}
       ORDER BY a.created_at DESC`
    )
    .all(...params);

  res.json({ assets: rows });
});

assetsRouter.get('/lookup/qr', requirePermission('assets', 'view'), async (req, res) => {
  const code = String(req.query.code || '').trim();
  if (!code) {
    res.status(400).json({ error: 'QR or Barcode value is required.' });
    return;
  }

  let lookupKey = code;
  if (code.startsWith('{')) {
    try {
      const parsed = JSON.parse(code) as { asset_code?: string; asset_uid?: string };
      lookupKey = parsed.asset_code || parsed.asset_uid || code;
    } catch {
      lookupKey = code;
    }
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    const qKey = postgrestQuote(lookupKey);
    const orParts = [
      `asset_code.eq.${qKey}`,
      `asset_uid.eq.${qKey}`,
      `barcode.eq.${qKey}`,
      `serial_number.eq.${qKey}`,
    ];
    if (UUID_REGEX.test(lookupKey)) orParts.push(`id.eq.${qKey}`);

    const [{ data: assetCandidates }, maps] = await Promise.all([
      supa.from('assets').select('*').or(orParts.join(',')).limit(5),
      getAssetLookupMaps(supa),
    ]);
    const rawAsset = (assetCandidates || [])[0] as Record<string, unknown> | undefined;
    if (!rawAsset) {
      res.status(404).json({ error: 'No hospital asset matched this QR/Barcode.' });
      return;
    }

    const asset = enrichAssetRow(rawAsset, maps);
    const assetId = String(rawAsset.id);

    const [{ data: outItems }, { data: inItems }, { data: custRes }] = await Promise.all([
      supa.from('outward_gate_pass_items').select('outward_pass_id, quantity_outward, quantity_returned').eq('asset_id', assetId),
      supa.from('inward_gate_pass_items').select('inward_pass_id, quantity_accepted').eq('asset_id', assetId),
      supa.from('asset_custody').select('*').eq('asset_id', assetId).order('created_at', { ascending: false }),
    ]);

    const outPassIds = Array.from(new Set((outItems || []).map((i) => String(i.outward_pass_id)).filter(Boolean)));
    const inPassIds = Array.from(new Set((inItems || []).map((i) => String(i.inward_pass_id)).filter(Boolean)));

    const [outPassesRes, inPassesRes] = await Promise.all([
      outPassIds.length > 0
        ? supa
            .from('outward_gate_passes')
            .select('id, pass_number, outward_date, destination_name, approval_status, return_status')
            .in('id', outPassIds)
        : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
      inPassIds.length > 0
        ? supa
            .from('inward_gate_passes')
            .select('id, pass_number, inward_date, vendor_id, approval_status')
            .in('id', inPassIds)
        : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    ]);

    const outM = indexBy((outPassesRes.data || []) as Array<Record<string, unknown>>);
    const inM = indexBy((inPassesRes.data || []) as Array<Record<string, unknown>>);

    const movements = [
      ...(outItems || []).map((oi) => {
        const p = outM.get(String(oi.outward_pass_id));
        return {
          movement_type: 'Outward',
          pass_number: p?.pass_number ?? null,
          movement_date: p?.outward_date ?? null,
          counterparty: p?.destination_name ?? null,
          approval_status: p?.approval_status ?? null,
          return_status: p?.return_status ?? null,
          qty: oi.quantity_outward,
          quantity_returned: oi.quantity_returned,
        };
      }),
      ...(inItems || []).map((ii) => {
        const p = inM.get(String(ii.inward_pass_id));
        const vName = p?.vendor_id ? maps.vndM.get(String(p.vendor_id))?.name : null;
        return {
          movement_type: 'Inward',
          pass_number: p?.pass_number ?? null,
          movement_date: p?.inward_date ?? null,
          counterparty: vName || 'Internal',
          approval_status: p?.approval_status ?? null,
          return_status: '',
          qty: ii.quantity_accepted,
          quantity_returned: 0,
        };
      }),
    ].sort((a, b) => String(b.movement_date || '').localeCompare(String(a.movement_date || '')));

    const custody = (custRes || []).map((c) => ({
      ...c,
      department_name: maps.deptM.get(String(c.department_id))?.name ?? null,
      employee_name: maps.empM.get(String(c.employee_id))?.name ?? null,
      location_name: c.location_id ? maps.locM.get(String(c.location_id))?.name ?? null : null,
    }));

    res.json({ asset, movements, custody });
    return;
  }

  const asset = db
    .prepare(
      `SELECT a.*,
              ac.name AS category_name,
              sub.name AS subcategory_name,
              atp.name AS asset_type_name,
              d.name AS department_name,
              l.name AS location_name,
              v.name AS vendor_name,
              e.name AS assigned_employee_name,
              cond.name AS condition_name,
              st.name AS status_name
       FROM assets a
       LEFT JOIN asset_categories ac ON ac.id = a.category_id
       LEFT JOIN asset_subcategories sub ON sub.id = a.subcategory_id
       LEFT JOIN asset_types atp ON atp.id = a.asset_type_id
       LEFT JOIN departments d ON d.id = a.current_department_id
       LEFT JOIN locations l ON l.id = a.current_location_id
       LEFT JOIN vendors v ON v.id = a.vendor_id
       LEFT JOIN employees e ON e.id = a.assigned_employee_id
       LEFT JOIN asset_conditions cond ON cond.id = a.condition_id
       LEFT JOIN asset_statuses st ON st.id = a.status_id
       WHERE a.asset_code = ? OR a.asset_uid = ? OR a.barcode = ? OR a.serial_number = ? OR a.id = ?`
    )
    .get(lookupKey, lookupKey, lookupKey, lookupKey, lookupKey) as Record<string, unknown> | undefined;

  if (!asset) {
    res.status(404).json({ error: 'No hospital asset matched this QR/Barcode.' });
    return;
  }

  const movements = db
    .prepare(
      `SELECT 'Outward' AS movement_type, ogp.pass_number, ogp.outward_date AS movement_date,
              ogp.destination_name AS counterparty, ogp.approval_status, ogp.return_status,
              oi.quantity_outward AS qty, oi.quantity_returned
       FROM outward_gate_pass_items oi
       JOIN outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
       WHERE oi.asset_id = ?
       UNION ALL
       SELECT 'Inward' AS movement_type, igp.pass_number, igp.inward_date AS movement_date,
              COALESCE(v.name, 'Internal') AS counterparty, igp.approval_status, '' AS return_status,
              ii.quantity_accepted AS qty, 0 AS quantity_returned
       FROM inward_gate_pass_items ii
       JOIN inward_gate_passes igp ON igp.id = ii.inward_pass_id
       LEFT JOIN vendors v ON v.id = igp.vendor_id
       WHERE ii.asset_id = ?
       ORDER BY movement_date DESC`
    )
    .all(String(asset.id), String(asset.id));

  const custody = db
    .prepare(
      `SELECT c.*, d.name AS department_name, e.name AS employee_name, l.name AS location_name
       FROM asset_custody c
       LEFT JOIN departments d ON d.id = c.department_id
       LEFT JOIN employees e ON e.id = c.employee_id
       LEFT JOIN locations l ON l.id = c.location_id
       WHERE c.asset_id = ? ORDER BY c.created_at DESC`
    )
    .all(String(asset.id));

  res.json({ asset, movements, custody });
});

assetsRouter.get('/software-licenses', requirePermission('assets', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: licsRows }, vendors, depts] = await Promise.all([
      supa.from('software_licenses').select('*').order('renewal_date', { ascending: true }),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
    ]);
    const lics = (licsRows || []) as Array<Record<string, unknown>>;
    const assetIds = Array.from(new Set(lics.map((sl) => String(sl.asset_id)).filter(Boolean)));
    const assetsRes =
      assetIds.length > 0
        ? await supa.from('assets').select('id, asset_code, asset_name').in('id', assetIds)
        : { data: [] as Array<Record<string, unknown>> };
    const aM = indexBy((assetsRes.data || []) as Array<Record<string, unknown>>);
    const vM = indexBy(vendors);
    const dM = indexBy(depts);
    const licenses = lics.map((sl) => {
      const a = aM.get(String(sl.asset_id));
      return {
        ...sl,
        asset_code: a?.asset_code ?? null,
        asset_name: a?.asset_name ?? null,
        vendor_name: sl.vendor_id ? vM.get(String(sl.vendor_id))?.name ?? null : null,
        department_name: sl.department_id ? dM.get(String(sl.department_id))?.name ?? null : null,
      };
    });
    res.json({ licenses });
    return;
  }

  const rows = db
    .prepare(
      `SELECT sl.*, a.asset_code, a.asset_name, v.name AS vendor_name, d.name AS department_name
       FROM software_licenses sl
       JOIN assets a ON a.id = sl.asset_id
       LEFT JOIN vendors v ON v.id = sl.vendor_id
       LEFT JOIN departments d ON d.id = sl.department_id
       ORDER BY sl.renewal_date ASC`
    )
    .all();
  res.json({ licenses: rows });
});

assetsRouter.get('/custody/all', requirePermission('assets', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: custRows }, depts, emps, locs] = await Promise.all([
      supa.from('asset_custody').select('*').order('created_at', { ascending: false }),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'employees', 'id, name, employee_id', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 30_000),
    ]);
    const custodies = (custRows || []) as Array<Record<string, unknown>>;
    const assetIds = Array.from(new Set(custodies.map((c) => String(c.asset_id)).filter(Boolean)));
    const assetsRes =
      assetIds.length > 0
        ? await supa.from('assets').select('id, asset_code, asset_name, serial_number').in('id', assetIds)
        : { data: [] as Array<Record<string, unknown>> };
    const aM = indexBy((assetsRes.data || []) as Array<Record<string, unknown>>);
    const dM = indexBy(depts);
    const eM = indexBy(emps);
    const lM = indexBy(locs);
    const custody = custodies
      .map((c) => {
        const a = aM.get(String(c.asset_id));
        const e = eM.get(String(c.employee_id));
        return {
          ...c,
          asset_code: a?.asset_code ?? null,
          asset_name: a?.asset_name ?? null,
          serial_number: a?.serial_number ?? null,
          department_name: dM.get(String(c.department_id))?.name ?? null,
          employee_name: e?.name ?? null,
          emp_code: e?.employee_id ?? null,
          location_name: c.location_id ? lM.get(String(c.location_id))?.name ?? null : null,
        };
      })
      .sort((a, b) => Number(Boolean((b as Record<string, unknown>).is_current)) - Number(Boolean((a as Record<string, unknown>).is_current)));
    res.json({ custody });
    return;
  }

  const rows = db
    .prepare(
      `SELECT c.*, a.asset_code, a.asset_name, a.serial_number,
              d.name AS department_name, e.name AS employee_name, e.employee_id AS emp_code,
              l.name AS location_name
       FROM asset_custody c
       JOIN assets a ON a.id = c.asset_id
       LEFT JOIN departments d ON d.id = c.department_id
       LEFT JOIN employees e ON e.id = c.employee_id
       LEFT JOIN locations l ON l.id = c.location_id
       ORDER BY c.is_current DESC, c.created_at DESC`
    )
    .all();
  res.json({ custody: rows });
});

assetsRouter.post('/custody', requirePermission('assets', 'edit'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    asset_id: z.string().min(1),
    department_id: z.string().min(1),
    employee_id: z.string().min(1),
    location_id: z.string().optional().nullable(),
    remarks: z.string().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Asset, Department, and Employee are required.' });
    return;
  }
  const d = parsed.data;
  const id = crypto.randomUUID();

  const supa = getSupabaseAdmin();
  if (supa) {
    await supa
      .from('asset_custody')
      .update({ is_current: false, handover_date: todayDateIst() })
      .eq('asset_id', d.asset_id)
      .eq('is_current', true);

    const { error } = await supa.from('asset_custody').insert({
      id,
      asset_id: d.asset_id,
      department_id: d.department_id,
      employee_id: d.employee_id,
      location_id: d.location_id || null,
      assignment_date: todayDateIst(),
      is_current: true,
      remarks: d.remarks || null,
      created_by: req.user!.id,
    });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    const patch: Record<string, unknown> = {
      current_department_id: d.department_id,
      assigned_employee_id: d.employee_id,
      updated_at: nowIsoIst(),
    };
    if (d.location_id) patch.current_location_id = d.location_id;
    await Promise.all([
      supa.from('assets').update(patch).eq('id', d.asset_id),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'CUSTODY_ASSIGNED',
        module: 'Asset Custody',
        recordId: id,
        newValue: d,
        ipAddress: req.ip,
      }),
    ]);
    invalidateDashboardCache();
    res.status(201).json({ id, message: 'Asset custody assigned.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE asset_custody SET is_current = 0, handover_date = ? WHERE asset_id = ? AND is_current = 1').run(
      todayDateIst(),
      d.asset_id
    );
    db.prepare(
      `INSERT INTO asset_custody (id, asset_id, department_id, employee_id, location_id, assignment_date, is_current, remarks, created_by)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    ).run(id, d.asset_id, d.department_id, d.employee_id, d.location_id || null, todayDateIst(), d.remarks || null, req.user!.id);

    db.prepare(
      'UPDATE assets SET current_department_id = ?, current_location_id = COALESCE(?, current_location_id), assigned_employee_id = ?, updated_at = ? WHERE id = ?'
    ).run(d.department_id, d.location_id || null, d.employee_id, nowIsoIst(), d.asset_id);

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'CUSTODY_ASSIGNED',
      module: 'Asset Custody',
      recordId: id,
      newValue: d,
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Custody assignment failed.' });
    return;
  }
  res.status(201).json({ id, message: 'Asset custody assigned.' });
});

assetsRouter.patch('/custody/:id/acknowledge', requirePermission('assets', 'view'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: row } = await supa.from('asset_custody').select('id').eq('id', id).maybeSingle();
    if (!row) {
      res.status(404).json({ error: 'Custody record not found.' });
      return;
    }
    await supa.from('asset_custody').update({ acknowledged: true, acknowledged_at: nowIsoIst() }).eq('id', id);
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'CUSTODY_ACKNOWLEDGED',
      module: 'Asset Custody',
      recordId: id,
      ipAddress: req.ip,
    });
    res.json({ message: 'Custody acknowledged.' });
    return;
  }

  const row = db.prepare('SELECT * FROM asset_custody WHERE id = ?').get(id);
  if (!row) {
    res.status(404).json({ error: 'Custody record not found.' });
    return;
  }
  db.prepare('UPDATE asset_custody SET acknowledged = 1, acknowledged_at = ? WHERE id = ?').run(nowIsoIst(), id);
  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'CUSTODY_ACKNOWLEDGED',
    module: 'Asset Custody',
    recordId: id,
    ipAddress: req.ip,
  });
  res.json({ message: 'Custody acknowledged.' });
});

assetsRouter.get('/:id', requirePermission('assets', 'view'), async (req, res) => {
  const { id } = req.params;
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: rawAsset }, maps, docsRes, custRes, repRes, repStats, outItemsRes, inItemsRes] =
      await Promise.all([
        supa.from('assets').select('*').eq('id', id).maybeSingle(),
        getAssetLookupMaps(supa),
        supa.from('asset_documents').select('*').eq('asset_id', id).order('created_at', { ascending: false }),
        supa.from('asset_custody').select('*').eq('asset_id', id).order('created_at', { ascending: false }),
        supa.from('repair_requests').select('*').eq('asset_id', id).order('created_at', { ascending: false }),
        supaCachedSelect<Record<string, unknown>>(supa, 'repair_statuses', 'id, name', 60_000),
        supa.from('outward_gate_pass_items').select('outward_pass_id, quantity_outward, quantity_returned').eq('asset_id', id),
        supa.from('inward_gate_pass_items').select('inward_pass_id, quantity_accepted').eq('asset_id', id),
      ]);

    if (!rawAsset) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }

    const asset = enrichAssetRow(rawAsset as Record<string, unknown>, maps);
    const outPassIds = Array.from(new Set((outItemsRes.data || []).map((i) => String(i.outward_pass_id)).filter(Boolean)));
    const inPassIds = Array.from(new Set((inItemsRes.data || []).map((i) => String(i.inward_pass_id)).filter(Boolean)));

    const [outPassesRes, inPassesRes] = await Promise.all([
      outPassIds.length > 0
        ? supa
            .from('outward_gate_passes')
            .select('id, pass_number, outward_date, destination_name, approval_status, return_status')
            .in('id', outPassIds)
        : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
      inPassIds.length > 0
        ? supa
            .from('inward_gate_passes')
            .select('id, pass_number, inward_date, vendor_id, approval_status')
            .in('id', inPassIds)
        : Promise.resolve({ data: [] as Array<Record<string, unknown>> }),
    ]);

    const rsM = indexBy(repStats);
    const outM = indexBy((outPassesRes.data || []) as Array<Record<string, unknown>>);
    const inM = indexBy((inPassesRes.data || []) as Array<Record<string, unknown>>);

    const custody = (custRes.data || []).map((c) => ({
      ...c,
      department_name: maps.deptM.get(String(c.department_id))?.name ?? null,
      employee_name: maps.empM.get(String(c.employee_id))?.name ?? null,
      location_name: c.location_id ? maps.locM.get(String(c.location_id))?.name ?? null : null,
    }));

    const repairs = (repRes.data || []).map((r) => ({
      ...r,
      repair_status_name: r.repair_status_id ? rsM.get(String(r.repair_status_id))?.name ?? null : null,
      vendor_name: r.vendor_id ? maps.vndM.get(String(r.vendor_id))?.name ?? null : null,
    }));

    const movements = [
      ...(outItemsRes.data || []).map((oi) => {
        const p = outM.get(String(oi.outward_pass_id));
        return {
          movement_type: 'Outward',
          pass_number: p?.pass_number ?? null,
          movement_date: p?.outward_date ?? null,
          counterparty: p?.destination_name ?? null,
          approval_status: p?.approval_status ?? null,
          return_status: p?.return_status ?? null,
          qty: oi.quantity_outward,
          quantity_returned: oi.quantity_returned,
        };
      }),
      ...(inItemsRes.data || []).map((ii) => {
        const p = inM.get(String(ii.inward_pass_id));
        return {
          movement_type: 'Inward',
          pass_number: p?.pass_number ?? null,
          movement_date: p?.inward_date ?? null,
          counterparty: p?.vendor_id ? maps.vndM.get(String(p.vendor_id))?.name || 'Internal' : 'Internal',
          approval_status: p?.approval_status ?? null,
          return_status: '',
          qty: ii.quantity_accepted,
          quantity_returned: 0,
        };
      }),
    ].sort((a, b) => String(b.movement_date || '').localeCompare(String(a.movement_date || '')));

    res.json({ asset, documents: docsRes.data || [], custody, repairs, movements });
    return;
  }

  const asset = db
    .prepare(
      `SELECT a.*,
              ac.name AS category_name,
              sub.name AS subcategory_name,
              atp.name AS asset_type_name,
              d.name AS department_name,
              l.name AS location_name,
              v.name AS vendor_name,
              e.name AS assigned_employee_name,
              cond.name AS condition_name,
              st.name AS status_name
       FROM assets a
       LEFT JOIN asset_categories ac ON ac.id = a.category_id
       LEFT JOIN asset_subcategories sub ON sub.id = a.subcategory_id
       LEFT JOIN asset_types atp ON atp.id = a.asset_type_id
       LEFT JOIN departments d ON d.id = a.current_department_id
       LEFT JOIN locations l ON l.id = a.current_location_id
       LEFT JOIN vendors v ON v.id = a.vendor_id
       LEFT JOIN employees e ON e.id = a.assigned_employee_id
       LEFT JOIN asset_conditions cond ON cond.id = a.condition_id
       LEFT JOIN asset_statuses st ON st.id = a.status_id
       WHERE a.id = ?`
    )
    .get(id);
  if (!asset) {
    res.status(404).json({ error: 'Asset not found.' });
    return;
  }
  const documents = db.prepare('SELECT * FROM asset_documents WHERE asset_id = ? ORDER BY created_at DESC').all(id);
  const custody = db
    .prepare(
      `SELECT c.*, d.name AS department_name, e.name AS employee_name, l.name AS location_name
       FROM asset_custody c
       LEFT JOIN departments d ON d.id = c.department_id
       LEFT JOIN employees e ON e.id = c.employee_id
       LEFT JOIN locations l ON l.id = c.location_id
       WHERE c.asset_id = ? ORDER BY c.created_at DESC`
    )
    .all(id);
  const repairs = db
    .prepare(
      `SELECT r.*, rs.name AS repair_status_name, v.name AS vendor_name
       FROM repair_requests r
       LEFT JOIN repair_statuses rs ON rs.id = r.repair_status_id
       LEFT JOIN vendors v ON v.id = r.vendor_id
       WHERE r.asset_id = ? ORDER BY r.created_at DESC`
    )
    .all(id);
  const movements = db
    .prepare(
      `SELECT 'Outward' AS movement_type, ogp.pass_number, ogp.outward_date AS movement_date,
              ogp.destination_name AS counterparty, ogp.approval_status, ogp.return_status,
              oi.quantity_outward AS qty, oi.quantity_returned
       FROM outward_gate_pass_items oi
       JOIN outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
       WHERE oi.asset_id = ?
       UNION ALL
       SELECT 'Inward' AS movement_type, igp.pass_number, igp.inward_date AS movement_date,
              COALESCE(v.name, 'Internal') AS counterparty, igp.approval_status, '' AS return_status,
              ii.quantity_accepted AS qty, 0 AS quantity_returned
       FROM inward_gate_pass_items ii
       JOIN inward_gate_passes igp ON igp.id = ii.inward_pass_id
       LEFT JOIN vendors v ON v.id = igp.vendor_id
       WHERE ii.asset_id = ?
       ORDER BY movement_date DESC`
    )
    .all(id, id);

  res.json({ asset, documents, custody, repairs, movements });
});

const assetSchema = z.object({
  asset_code: z.string().trim().min(2).max(60),
  asset_name: z.string().trim().min(2).max(160),
  category_id: z.string().min(1),
  subcategory_id: z.string().optional().nullable(),
  asset_type_id: z.string().min(1),
  description: z.string().optional().nullable(),
  manufacturer: z.string().optional().nullable(),
  model_number: z.string().optional().nullable(),
  serial_number: z.string().optional().nullable(),
  barcode: z.string().optional().nullable(),
  quantity: z.coerce.number().positive().default(1),
  unit: z.string().default('Nos'),
  purchase_date: z.string().optional().nullable(),
  purchase_cost: z.coerce.number().min(0).default(0),
  invoice_number: z.string().optional().nullable(),
  warranty_start_date: z.string().optional().nullable(),
  warranty_end_date: z.string().optional().nullable(),
  amc_start_date: z.string().optional().nullable(),
  amc_end_date: z.string().optional().nullable(),
  vendor_id: z.string().optional().nullable(),
  current_department_id: z.string().min(1),
  current_location_id: z.string().optional().nullable(),
  assigned_employee_id: z.string().optional().nullable(),
  condition_id: z.string().min(1),
  status_id: z.string().min(1),
  license_key_masked: z.string().optional().nullable(),
  license_type: z.string().optional().nullable(),
  seats_total: z.coerce.number().int().min(1).optional(),
  renewal_date: z.string().optional().nullable(),
});

assetsRouter.post('/', requirePermission('assets', 'create'), async (req: AuthenticatedRequest, res) => {
  const parsed = assetSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid asset details.' });
    return;
  }
  const d = parsed.data;

  const supa = getSupabaseAdmin();
  if (supa) {
    const dupFilters = [`asset_code.ilike.${postgrestQuote(d.asset_code.trim())}`];
    if (d.serial_number && d.serial_number.trim()) {
      dupFilters.push(`serial_number.ilike.${postgrestQuote(d.serial_number.trim())}`);
    }

    const [{ data: dupRows }, { count: assetCount }, assetTypes] = await Promise.all([
      supa.from('assets').select('id, asset_code, serial_number').or(dupFilters.join(',')).limit(5),
      supa.from('assets').select('id', { count: 'exact', head: true }),
      supaCachedSelect<{ id: string; code: string }>(supa, 'asset_types', 'id, code', 60_000),
    ]);

    if (d.serial_number && d.serial_number.trim()) {
      const snLower = d.serial_number.trim().toLowerCase();
      const dupSn = (dupRows || []).find((a) => a.serial_number?.toLowerCase() === snLower);
      if (dupSn) {
        res.status(409).json({
          error: `Duplicate Serial Number blocked: '${d.serial_number}' is already registered under ${dupSn.asset_code}.`,
        });
        return;
      }
    }
    const codeLower = d.asset_code.trim().toLowerCase();
    if ((dupRows || []).find((a) => String(a.asset_code).toLowerCase() === codeLower)) {
      res.status(409).json({ error: `Asset Code '${d.asset_code}' already exists.` });
      return;
    }

    const uid = `AST-2026-${String((assetCount ?? 0) + 1).padStart(4, '0')}`;
    const id = crypto.randomUUID();
    const qrPayload = JSON.stringify({
      system: 'HAM-GPMS',
      hospital: 'Haria L G Rotary Hospital',
      asset_uid: uid,
      asset_code: d.asset_code,
      serial_number: d.serial_number || null,
    });

    const { error } = await supa.from('assets').insert({
      id,
      asset_uid: uid,
      asset_code: d.asset_code,
      asset_name: d.asset_name,
      category_id: d.category_id,
      subcategory_id: d.subcategory_id || null,
      asset_type_id: d.asset_type_id,
      description: d.description || null,
      manufacturer: d.manufacturer || null,
      model_number: d.model_number || null,
      serial_number: d.serial_number?.trim() || null,
      barcode: d.barcode?.trim() || d.asset_code,
      qr_code_payload: qrPayload,
      quantity: d.quantity,
      unit: d.unit,
      purchase_date: d.purchase_date || null,
      purchase_cost: d.purchase_cost,
      invoice_number: d.invoice_number || null,
      warranty_start_date: d.warranty_start_date || null,
      warranty_end_date: d.warranty_end_date || null,
      amc_start_date: d.amc_start_date || null,
      amc_end_date: d.amc_end_date || null,
      vendor_id: d.vendor_id || null,
      current_department_id: d.current_department_id,
      current_location_id: d.current_location_id || null,
      assigned_employee_id: d.assigned_employee_id || null,
      condition_id: d.condition_id,
      status_id: d.status_id,
      created_by: req.user!.id,
    });
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    const postTasks: Promise<unknown>[] = [
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'ASSET_CREATED',
        module: 'Asset Registry',
        recordId: id,
        newValue: { asset_uid: uid, asset_code: d.asset_code, asset_name: d.asset_name, serial_number: d.serial_number },
        ipAddress: req.ip,
      }),
    ];

    if (d.assigned_employee_id) {
      postTasks.push(
        Promise.resolve(
          supa.from('asset_custody').insert({
            id: crypto.randomUUID(),
            asset_id: id,
            department_id: d.current_department_id,
            employee_id: d.assigned_employee_id,
            location_id: d.current_location_id || null,
            assignment_date: todayDateIst(),
            is_current: true,
            remarks: 'Initial asset registration custody',
            created_by: req.user!.id,
          })
        )
      );
    }

    const assetTypeRow = assetTypes.find((t) => String(t.id) === d.asset_type_id);
    if (assetTypeRow?.code === 'INTANGIBLE') {
      postTasks.push(
        Promise.resolve(
          supa.from('software_licenses').insert({
            id: crypto.randomUUID(),
            asset_id: id,
            software_name: d.asset_name,
            license_key_masked: d.license_key_masked || 'MASKED-KEY',
            license_type: d.license_type || 'Enterprise Subscription',
            seats_total: d.seats_total || Math.max(1, Math.round(d.quantity)),
            seats_used: 0,
            renewal_date: d.renewal_date || d.amc_end_date || d.warranty_end_date || null,
            vendor_id: d.vendor_id || null,
            department_id: d.current_department_id,
            status: 'Active',
          })
        )
      );
    }

    await Promise.all(postTasks);
    invalidateDashboardCache();
    res.status(201).json({ id, asset_uid: uid, message: 'Asset registered successfully.' });
    return;
  }

  if (d.serial_number && d.serial_number.trim()) {
    const dupSn = db
      .prepare('SELECT id, asset_code FROM assets WHERE lower(serial_number) = ?')
      .get(d.serial_number.trim().toLowerCase()) as { id: string; asset_code: string } | undefined;
    if (dupSn) {
      res.status(409).json({
        error: `Duplicate Serial Number blocked: '${d.serial_number}' is already registered under ${dupSn.asset_code}.`,
      });
      return;
    }
  }
  const dupCode = db.prepare('SELECT id FROM assets WHERE lower(asset_code) = ?').get(d.asset_code.toLowerCase());
  if (dupCode) {
    res.status(409).json({ error: `Asset Code '${d.asset_code}' already exists.` });
    return;
  }

  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM assets').get() as { cnt: number };
  const uid = `AST-2026-${String(countRow.cnt + 1).padStart(4, '0')}`;
  const id = crypto.randomUUID();
  const qrPayload = JSON.stringify({
    system: 'HAM-GPMS',
    hospital: 'Haria L G Rotary Hospital',
    asset_uid: uid,
    asset_code: d.asset_code,
    serial_number: d.serial_number || null,
  });

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO assets (
        id, asset_uid, asset_code, asset_name, category_id, subcategory_id, asset_type_id,
        description, manufacturer, model_number, serial_number, barcode, qr_code_payload,
        quantity, unit, purchase_date, purchase_cost, invoice_number,
        warranty_start_date, warranty_end_date, amc_start_date, amc_end_date,
        vendor_id, current_department_id, current_location_id, assigned_employee_id,
        condition_id, status_id, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id, uid, d.asset_code, d.asset_name, d.category_id, d.subcategory_id || null, d.asset_type_id,
      d.description || null, d.manufacturer || null, d.model_number || null,
      d.serial_number?.trim() || null, d.barcode?.trim() || d.asset_code, qrPayload,
      d.quantity, d.unit, d.purchase_date || null, d.purchase_cost, d.invoice_number || null,
      d.warranty_start_date || null, d.warranty_end_date || null, d.amc_start_date || null, d.amc_end_date || null,
      d.vendor_id || null, d.current_department_id, d.current_location_id || null, d.assigned_employee_id || null,
      d.condition_id, d.status_id, req.user!.id
    );

    if (d.assigned_employee_id) {
      db.prepare(
        `INSERT INTO asset_custody (id, asset_id, department_id, employee_id, location_id, assignment_date, is_current, remarks, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 1, 'Initial asset registration custody', ?)`
      ).run(
        crypto.randomUUID(),
        id,
        d.current_department_id,
        d.assigned_employee_id,
        d.current_location_id || null,
        todayDateIst(),
        req.user!.id
      );
    }

    const assetTypeRow = db.prepare('SELECT code FROM asset_types WHERE id = ?').get(d.asset_type_id) as
      | { code: string }
      | undefined;
    if (assetTypeRow?.code === 'INTANGIBLE') {
      db.prepare(
        `INSERT INTO software_licenses (id, asset_id, software_name, license_key_masked, license_type, seats_total, seats_used, renewal_date, vendor_id, department_id, status)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'Active')`
      ).run(
        crypto.randomUUID(),
        id,
        d.asset_name,
        d.license_key_masked || 'MASKED-KEY',
        d.license_type || 'Enterprise Subscription',
        d.seats_total || Math.max(1, Math.round(d.quantity)),
        d.renewal_date || d.amc_end_date || d.warranty_end_date || null,
        d.vendor_id || null,
        d.current_department_id
      );
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ASSET_CREATED',
      module: 'Asset Registry',
      recordId: id,
      newValue: { asset_uid: uid, asset_code: d.asset_code, asset_name: d.asset_name, serial_number: d.serial_number },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err instanceof Error ? err.message : 'Asset registration failed.' });
    return;
  }

  res.status(201).json({ id, asset_uid: uid, message: 'Asset registered successfully.' });
});

assetsRouter.put('/:id', requirePermission('assets', 'edit'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const parsed = assetSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid asset update.' });
    return;
  }
  const d = parsed.data;
  const fields = [
    'asset_name', 'category_id', 'subcategory_id', 'asset_type_id', 'description',
    'manufacturer', 'model_number', 'serial_number', 'quantity', 'unit',
    'purchase_date', 'purchase_cost', 'invoice_number', 'warranty_start_date',
    'warranty_end_date', 'amc_start_date', 'amc_end_date', 'vendor_id',
    'current_department_id', 'current_location_id', 'assigned_employee_id',
    'condition_id', 'status_id',
  ] as const;

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: previous } = await supa.from('assets').select('*').eq('id', id).maybeSingle();
    if (!previous) {
      res.status(404).json({ error: 'Asset not found.' });
      return;
    }

    if (d.serial_number && d.serial_number.trim().toLowerCase() !== String(previous.serial_number || '').toLowerCase()) {
      const snTrim = d.serial_number.trim();
      const { data: dupSnRows } = await supa
        .from('assets')
        .select('id, serial_number')
        .ilike('serial_number', snTrim)
        .neq('id', id)
        .limit(5);
      if ((dupSnRows || []).some((a) => String(a.serial_number || '').toLowerCase() === snTrim.toLowerCase())) {
        res.status(409).json({ error: `Duplicate serial number '${d.serial_number}' already exists.` });
        return;
      }
    }

    const patch: Record<string, unknown> = { updated_at: nowIsoIst() };
    let count = 0;
    for (const f of fields) {
      if ((d as Record<string, unknown>)[f] !== undefined) {
        const val = (d as Record<string, unknown>)[f];
        patch[f] = val === '' ? null : val;
        count++;
      }
    }
    if (count === 0) {
      res.status(400).json({ error: 'No fields to update.' });
      return;
    }

    const { data: updated, error } = await supa.from('assets').update(patch).eq('id', id).select('*').single();
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ASSET_MODIFIED',
      module: 'Asset Registry',
      recordId: id,
      previousValue: previous,
      newValue: updated,
      ipAddress: req.ip,
    });
    invalidateDashboardCache();
    res.json({ asset: updated });
    return;
  }

  const previous = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!previous) {
    res.status(404).json({ error: 'Asset not found.' });
    return;
  }

  if (d.serial_number && d.serial_number.trim().toLowerCase() !== String(previous.serial_number || '').toLowerCase()) {
    const dupSn = db
      .prepare('SELECT id FROM assets WHERE lower(serial_number) = ? AND id != ?')
      .get(d.serial_number.trim().toLowerCase(), id);
    if (dupSn) {
      res.status(409).json({ error: `Duplicate serial number '${d.serial_number}' already exists.` });
      return;
    }
  }

  const updates: string[] = [];
  const params: SqlVal[] = [];
  for (const f of fields) {
    if ((d as Record<string, unknown>)[f] !== undefined) {
      updates.push(`${f} = ?`);
      const val = (d as Record<string, unknown>)[f];
      params.push(toSqlVal(val));
    }
  }
  if (updates.length === 0) {
    res.status(400).json({ error: 'No fields to update.' });
    return;
  }
  updates.push('updated_at = ?');
  params.push(nowIsoIst(), id);

  db.prepare(`UPDATE assets SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  const updated = db.prepare('SELECT * FROM assets WHERE id = ?').get(id);

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'ASSET_MODIFIED',
    module: 'Asset Registry',
    recordId: id,
    previousValue: previous,
    newValue: updated,
    ipAddress: req.ip,
  });

  res.json({ asset: updated });
});

assetsRouter.post('/import', requirePermission('assets', 'create'), async (req: AuthenticatedRequest, res) => {
  const rows = Array.isArray(req.body?.rows) ? (req.body.rows as Record<string, unknown>[]) : [];
  if (rows.length === 0) {
    res.status(400).json({ error: 'No asset rows supplied.' });
    return;
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: defType }, { data: defCat }, { data: defDept }, { data: defCond }, { data: defStat }] =
      await Promise.all([
        supa.from('asset_types').select('id').eq('code', 'FIXED').maybeSingle(),
        supa.from('asset_categories').select('id').limit(1).maybeSingle(),
        supa.from('departments').select('id').limit(1).maybeSingle(),
        supa.from('asset_conditions').select('id').eq('code', 'GOOD').maybeSingle(),
        supa.from('asset_statuses').select('id').eq('code', 'ACT').maybeSingle(),
      ]);

    let inserted = 0;
    const errors: string[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const code = String(r.asset_code || '').trim();
      const name = String(r.asset_name || '').trim();
      if (!code || !name) {
        errors.push(`Row ${i + 1}: asset_code and asset_name required.`);
        continue;
      }
      const id = crypto.randomUUID();
      const uid = `AST-2026-IMP-${String(Date.now()).slice(-4)}-${i + 1}`;
      const { error } = await supa.from('assets').insert({
        id,
        asset_uid: uid,
        asset_code: code,
        asset_name: name,
        category_id: String(r.category_id || defCat?.id),
        asset_type_id: String(r.asset_type_id || defType?.id),
        manufacturer: r.manufacturer ? String(r.manufacturer) : null,
        model_number: r.model_number ? String(r.model_number) : null,
        serial_number: r.serial_number ? String(r.serial_number) : null,
        barcode: code,
        qr_code_payload: JSON.stringify({ system: 'HAM-GPMS', asset_code: code, asset_uid: uid }),
        quantity: Number(r.quantity || 1),
        purchase_cost: Number(r.purchase_cost || 0),
        current_department_id: String(r.current_department_id || defDept?.id),
        condition_id: String(r.condition_id || defCond?.id),
        status_id: String(r.status_id || defStat?.id),
        created_by: req.user!.id,
      });
      if (error) errors.push(`Row ${i + 1} (${code}): ${error.message}`);
      else inserted++;
    }
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ASSETS_BULK_IMPORTED',
      module: 'Asset Registry',
      newValue: { inserted, failed: errors.length },
      ipAddress: req.ip,
    });
    invalidateDashboardCache();
    res.json({ inserted, errors });
    return;
  }

  const defaultType = (db.prepare("SELECT id FROM asset_types WHERE code='FIXED'").get() as { id: string } | undefined)?.id;
  const defaultCat = (db.prepare('SELECT id FROM asset_categories LIMIT 1').get() as { id: string } | undefined)?.id;
  const defaultDept = (db.prepare('SELECT id FROM departments LIMIT 1').get() as { id: string } | undefined)?.id;
  const defaultCond = (db.prepare("SELECT id FROM asset_conditions WHERE code='GOOD'").get() as { id: string } | undefined)?.id;
  const defaultStat = (db.prepare("SELECT id FROM asset_statuses WHERE code='ACT'").get() as { id: string } | undefined)?.id;

  let inserted = 0;
  const errors: string[] = [];

  db.exec('BEGIN');
  try {
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const code = String(r.asset_code || '').trim();
      const name = String(r.asset_name || '').trim();
      if (!code || !name) {
        errors.push(`Row ${i + 1}: asset_code and asset_name required.`);
        continue;
      }
      const id = crypto.randomUUID();
      const uid = `AST-2026-IMP-${String(Date.now()).slice(-4)}-${i + 1}`;
      try {
        db.prepare(
          `INSERT INTO assets (
            id, asset_uid, asset_code, asset_name, category_id, asset_type_id,
            manufacturer, model_number, serial_number, barcode, qr_code_payload,
            quantity, purchase_cost, current_department_id, condition_id, status_id, created_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id, uid, code, name,
          String(r.category_id || defaultCat),
          String(r.asset_type_id || defaultType),
          r.manufacturer ? String(r.manufacturer) : null,
          r.model_number ? String(r.model_number) : null,
          r.serial_number ? String(r.serial_number) : null,
          code,
          JSON.stringify({ system: 'HAM-GPMS', asset_code: code, asset_uid: uid }),
          Number(r.quantity || 1),
          Number(r.purchase_cost || 0),
          String(r.current_department_id || defaultDept),
          String(r.condition_id || defaultCond),
          String(r.status_id || defaultStat),
          req.user!.id
        );
        inserted++;
      } catch (e) {
        errors.push(`Row ${i + 1} (${code}): ${e instanceof Error ? e.message : 'duplicate entry'}`);
      }
    }
    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ASSETS_BULK_IMPORTED',
      module: 'Asset Registry',
      newValue: { inserted, failed: errors.length },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Import failed.' });
    return;
  }

  res.json({ inserted, errors });
});

// Document Upload & Authenticated Download
const uploadSchema = z.object({
  bucket: z.string().min(1),
  file_name: z.string().min(1).max(180),
  mime_type: z.string().default('application/octet-stream'),
  base64_data: z.string().min(1),
  asset_id: z.string().optional().nullable(),
  document_type: z.string().optional().nullable(),
  related_module: z.string().optional().nullable(),
  related_id: z.string().optional().nullable(),
});

assetsRouter.post('/documents/upload', async (req: AuthenticatedRequest, res) => {
  const parsed = uploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid document upload payload.' });
    return;
  }
  const d = parsed.data;
  if (!ALLOWED_BUCKETS.has(d.bucket)) {
    res.status(400).json({ error: 'Invalid storage bucket.' });
    return;
  }

  const rawBase64 = d.base64_data.includes(',') ? d.base64_data.split(',')[1] : d.base64_data;
  const buf = Buffer.from(rawBase64, 'base64');
  if (buf.length > 5 * 1024 * 1024) {
    res.status(413).json({ error: 'File exceeds 5MB upload limit.' });
    return;
  }

  const safeName = path.basename(d.file_name).replace(/[^a-zA-Z0-9._-]/g, '_');
  const uniqueName = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`;
  const docId = crypto.randomUUID();
  const relPath = `${d.bucket}/${uniqueName}`;

  const supa = getSupabaseAdmin();
  if (supa) {
    const { error: upErr } = await supa.storage.from(d.bucket).upload(uniqueName, buf, { contentType: d.mime_type });
    if (upErr) {
      res.status(400).json({ error: `Supabase Storage Error: ${upErr.message}` });
      return;
    }

    const basePayload = {
      id: docId,
      asset_id: d.asset_id || null,
      bucket: d.bucket,
      file_name: safeName,
      storage_path: relPath,
      mime_type: d.mime_type,
      file_size: buf.length,
      document_type: d.document_type || 'General',
      uploaded_by: req.user!.id,
    };

    const { error: dbErr } = await supa.from('asset_documents').insert({
      ...basePayload,
      related_module: d.related_module || null,
      related_id: d.related_id || null,
    });
    if (dbErr && dbErr.message.includes('related_module')) {
      await supa.from('asset_documents').insert(basePayload);
    }

    res.status(201).json({ id: docId, file_name: safeName, storage_path: relPath });
    return;
  }

  const bucketDir = path.resolve(UPLOADS_ROOT, d.bucket);
  if (!bucketDir.startsWith(UPLOADS_ROOT + path.sep)) {
    res.status(400).json({ error: 'Invalid storage path.' });
    return;
  }
  if (!fs.existsSync(bucketDir)) fs.mkdirSync(bucketDir, { recursive: true });

  const fullPath = path.resolve(bucketDir, uniqueName);
  if (!fullPath.startsWith(bucketDir + path.sep)) {
    res.status(400).json({ error: 'Invalid filename.' });
    return;
  }

  fs.writeFileSync(fullPath, buf);

  db.prepare(
    `INSERT INTO asset_documents (id, asset_id, bucket, file_name, storage_path, mime_type, file_size, document_type, related_module, related_id, uploaded_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    docId,
    d.asset_id || null,
    d.bucket,
    safeName,
    relPath,
    d.mime_type,
    buf.length,
    d.document_type || 'General',
    d.related_module || null,
    d.related_id || null,
    req.user!.id
  );

  res.status(201).json({ id: docId, file_name: safeName, storage_path: relPath });
});

assetsRouter.get('/documents/:id/download', async (req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: doc } = await supa.from('asset_documents').select('*').eq('id', req.params.id).maybeSingle();
    if (!doc) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }
    const objectKey = String(doc.storage_path).startsWith(`${doc.bucket}/`)
      ? String(doc.storage_path).slice(String(doc.bucket).length + 1)
      : String(doc.storage_path);
    const { data: fileBlob, error } = await supa.storage.from(String(doc.bucket)).download(objectKey);
    if (error || !fileBlob) {
      res.status(404).json({ error: 'Document file missing on Supabase Storage.' });
      return;
    }
    const buf = Buffer.from(await fileBlob.arrayBuffer());
    res.setHeader('Content-Type', String(doc.mime_type || 'application/octet-stream'));
    res.setHeader('Content-Disposition', `attachment; filename="${doc.file_name}"`);
    res.send(buf);
    return;
  }

  const doc = db.prepare('SELECT * FROM asset_documents WHERE id = ?').get(req.params.id) as
    | { bucket: string; file_name: string; storage_path: string; mime_type: string }
    | undefined;
  if (!doc) {
    res.status(404).json({ error: 'Document not found.' });
    return;
  }

  const resolved = path.resolve(UPLOADS_ROOT, doc.storage_path);
  if (!resolved.startsWith(UPLOADS_ROOT + path.sep) || !fs.existsSync(resolved)) {
    res.status(404).json({ error: 'Document file missing on storage.' });
    return;
  }

  res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${doc.file_name}"`);
  res.sendFile(resolved);
});
