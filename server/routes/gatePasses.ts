import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { type AuthenticatedRequest, requireAuth, requirePermission } from '../auth.ts';
import {
  createNotification,
  currentTimeIst,
  db,
  generateDocumentNumber,
  nowIsoIst,
  todayDateIst,
  writeAuditLog,
} from '../db.ts';
import {
  indexBy,
  invalidateDashboardCache,
  supaCachedSelect,
  supaCreateNotification,
  supaGenerateDocumentNumber,
  supaWriteAuditLog,
} from '../supaStore.ts';
import { getSupabaseAdmin } from '../supabaseAdmin.ts';
import { enqueueEmailEvent, type EmailEventItem } from '../emailService.ts';

export const gatePassesRouter = Router();
gatePassesRouter.use(requireAuth);

function computeDaysOutstanding(outwardDate: string, expectedReturnDate: string | null, pendingQty: number): number {
  if (pendingQty <= 0) return 0;
  const refDate = expectedReturnDate || outwardDate;
  const today = new Date(todayDateIst() + 'T00:00:00Z');
  const target = new Date(refDate + 'T00:00:00Z');
  const diff = Math.floor((today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24));
  return Math.max(0, diff);
}

function mapNonReturnableStatusCode(purposeStr?: string | null): string {
  const p = String(purposeStr || '').toLowerCase();
  if (p.includes('donat')) return 'DONATED';
  if (p.includes('sale') || p.includes('sold')) return 'SOLD';
  if (p.includes('scrap')) return 'SCR';
  if (p.includes('write')) return 'WRITEOFF';
  return 'PERM_DISP';
}

// ============================================================================
// OUTWARD GATE PASSES
// ============================================================================
gatePassesRouter.get('/outward', requirePermission('outward', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: passesRows }, { data: itemsRows }, depts, profiles, vendors, purposes] = await Promise.all([
      supa.from('outward_gate_passes').select('*').order('created_at', { ascending: false }),
      supa.from('outward_gate_pass_items').select('*'),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'outward_purposes', 'id, name', 60_000),
    ]);
    const passes = (passesRows || []) as Array<Record<string, unknown>>;
    const items = (itemsRows || []) as Array<Record<string, unknown>>;

    const dM = indexBy(depts);
    const pM = indexBy(profiles);
    const vM = indexBy(vendors);
    const opM = indexBy(purposes);
    const today = todayDateIst();

    const enriched = passes.map((pass) => {
      const pItems = items.filter((i) => String(i.outward_pass_id) === String(pass.id));
      const retItems = pItems.filter((i) => String(i.movement_classification || 'returnable') !== 'non_returnable');
      const nonRetItems = pItems.filter((i) => String(i.movement_classification || 'returnable') === 'non_returnable');

      const totalOutward = pItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
      const returnableOutward = retItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
      const nonReturnableOutward = nonRetItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
      const returned = retItems.reduce((s, i) => s + Number(i.quantity_returned || 0), 0);
      const pending = Math.max(0, returnableOutward - returned);

      const earliestPendingExpected = retItems
        .filter((i) => Number(i.quantity_outward || 0) - Number(i.quantity_returned || 0) > 0)
        .map((i) => (i.expected_return_date ? String(i.expected_return_date) : pass.expected_return_date ? String(pass.expected_return_date) : ''))
        .filter(Boolean)
        .sort()[0] || (pass.expected_return_date ? String(pass.expected_return_date) : null);

      const hasReturnable = returnableOutward > 0;
      const hasNonReturnable = nonReturnableOutward > 0;
      const movementCategory =
        hasReturnable && hasNonReturnable ? 'Mixed' : hasNonReturnable ? 'Non-Returnable' : 'Returnable';

      let trackerStatus = String(pass.return_status);
      if (pass.approval_status === 'Pending Approval' || pass.approval_status === 'In Review' || pass.approval_status === 'Approved') {
        trackerStatus = 'Approval Pending';
      } else if (pass.approval_status === 'Rejected') {
        trackerStatus = 'Rejected';
      } else if (pass.approval_status === 'Sent Back') {
        trackerStatus = 'Sent Back';
      } else if (!hasReturnable) {
        trackerStatus = 'Non-Returnable';
      } else if (pending <= 0 && returnableOutward > 0) {
        trackerStatus = 'Fully Returned';
      } else if (earliestPendingExpected && earliestPendingExpected < today && pending > 0) {
        trackerStatus = 'Overdue';
      } else if (returned > 0 && pending > 0) {
        trackerStatus = 'Partially Returned';
      } else {
        trackerStatus = 'Outward Active';
      }

      return {
        ...pass,
        department_name: dM.get(String(pass.requesting_department_id))?.name ?? null,
        requested_by_name: pM.get(String(pass.requested_by))?.employee_name ?? null,
        vendor_name: pass.vendor_id ? vM.get(String(pass.vendor_id))?.name ?? null : null,
        purpose_name: opM.get(String(pass.purpose_id))?.name ?? null,
        approved_by_name: pass.approved_by ? pM.get(String(pass.approved_by))?.employee_name ?? null : null,
        security_verified_by_name: pass.security_verified_by
          ? pM.get(String(pass.security_verified_by))?.employee_name ?? null
          : null,
        has_returnable: hasReturnable,
        has_non_returnable: hasNonReturnable,
        movement_category: movementCategory,
        total_outward: totalOutward,
        total_returnable_qty: returnableOutward,
        total_non_returnable_qty: nonReturnableOutward,
        total_expected_return_qty: returnableOutward,
        total_returned: returned,
        total_pending: pending,
        computed_status: trackerStatus,
        days_overdue:
          hasReturnable && earliestPendingExpected && earliestPendingExpected < today && pending > 0
            ? computeDaysOutstanding(String(pass.outward_date), earliestPendingExpected, pending)
            : 0,
      };
    });

    res.json({ passes: enriched });
    return;
  }

  const passes = db
    .prepare(
      `SELECT ogp.*,
              d.name AS department_name,
              p.employee_name AS requested_by_name,
              v.name AS vendor_name,
              op.name AS purpose_name,
              ap.employee_name AS approved_by_name,
              sp.employee_name AS security_verified_by_name,
              COALESCE(SUM(oi.quantity_outward), 0) AS total_outward,
              COALESCE(SUM(CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'returnable' THEN oi.quantity_outward ELSE 0 END), 0) AS returnable_outward,
              COALESCE(SUM(CASE WHEN oi.movement_classification = 'non_returnable' THEN oi.quantity_outward ELSE 0 END), 0) AS non_returnable_outward,
              COALESCE(SUM(CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'returnable' THEN oi.quantity_returned ELSE 0 END), 0) AS total_returned,
              COALESCE(SUM(CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'returnable' THEN (oi.quantity_outward - oi.quantity_returned) ELSE 0 END), 0) AS total_pending,
              MIN(CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'returnable' AND (oi.quantity_outward - oi.quantity_returned) > 0 THEN COALESCE(oi.expected_return_date, ogp.expected_return_date) ELSE NULL END) AS earliest_pending_expected
       FROM outward_gate_passes ogp
       LEFT JOIN departments d ON d.id = ogp.requesting_department_id
       LEFT JOIN profiles p ON p.id = ogp.requested_by
       LEFT JOIN vendors v ON v.id = ogp.vendor_id
       LEFT JOIN outward_purposes op ON op.id = ogp.purpose_id
       LEFT JOIN profiles ap ON ap.id = ogp.approved_by
       LEFT JOIN profiles sp ON sp.id = ogp.security_verified_by
       LEFT JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
       GROUP BY ogp.id
       ORDER BY ogp.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const today = todayDateIst();
  const enriched = passes.map((pass) => {
    const pending = Math.max(0, Number(pass.total_pending || 0));
    const returned = Number(pass.total_returned || 0);
    const returnableOutward = Number(pass.returnable_outward || 0);
    const nonReturnableOutward = Number(pass.non_returnable_outward || 0);
    const expected = (pass.earliest_pending_expected || pass.expected_return_date)
      ? String(pass.earliest_pending_expected || pass.expected_return_date)
      : null;

    const hasReturnable = returnableOutward > 0;
    const hasNonReturnable = nonReturnableOutward > 0;
    const movementCategory =
      hasReturnable && hasNonReturnable ? 'Mixed' : hasNonReturnable ? 'Non-Returnable' : 'Returnable';

    let trackerStatus = String(pass.return_status);
    if (pass.approval_status === 'Pending Approval' || pass.approval_status === 'In Review' || pass.approval_status === 'Approved') {
      trackerStatus = 'Approval Pending';
    } else if (pass.approval_status === 'Rejected') {
      trackerStatus = 'Rejected';
    } else if (pass.approval_status === 'Sent Back') {
      trackerStatus = 'Sent Back';
    } else if (!hasReturnable) {
      trackerStatus = 'Non-Returnable';
    } else if (pending <= 0 && returnableOutward > 0) {
      trackerStatus = 'Fully Returned';
    } else if (expected && expected < today && pending > 0) {
      trackerStatus = 'Overdue';
    } else if (returned > 0 && pending > 0) {
      trackerStatus = 'Partially Returned';
    } else {
      trackerStatus = 'Outward Active';
    }

    return {
      ...pass,
      has_returnable: hasReturnable,
      has_non_returnable: hasNonReturnable,
      movement_category: movementCategory,
      total_returnable_qty: returnableOutward,
      total_non_returnable_qty: nonReturnableOutward,
      total_expected_return_qty: returnableOutward,
      computed_status: trackerStatus,
      days_overdue:
        hasReturnable && expected && expected < today && pending > 0
          ? computeDaysOutstanding(String(pass.outward_date), expected, pending)
          : 0,
    };
  });

  res.json({ passes: enriched });
});

gatePassesRouter.get('/outward/:id', requirePermission('outward', 'view'), async (req, res) => {
  const { id } = req.params;
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: passRaw } = await supa.from('outward_gate_passes').select('*').eq('id', id).maybeSingle();
    if (!passRaw) {
      res.status(404).json({ error: 'Outward gate pass not found.' });
      return;
    }

    const [depts, profiles, vendors, purposes, cats, itemsRes, appsRes, inPassesRes, inTypes, docsRes] =
      await Promise.all([
        supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'outward_purposes', 'id, name', 60_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name', 30_000),
        supa.from('outward_gate_pass_items').select('*').eq('outward_pass_id', id),
        supa
          .from('approval_transactions')
          .select('*')
          .eq('module', 'outward_gate_passes')
          .eq('record_id', id)
          .order('step_sequence', { ascending: true }),
        supa
          .from('inward_gate_passes')
          .select('*')
          .eq('reference_outward_pass_id', id)
          .order('inward_date', { ascending: false }),
        supaCachedSelect<Record<string, unknown>>(supa, 'inward_types', 'id, name', 60_000),
        supa
          .from('asset_documents')
          .select('*')
          .eq('related_id', id)
          .order('created_at', { ascending: false })
          .then((r) => r, () => ({ data: [] })),
      ]);

    const linkedInwardIds = (inPassesRes.data || []).map((igp) => String(igp.id));
    const inItemsRes =
      linkedInwardIds.length > 0
        ? await supa
            .from('inward_gate_pass_items')
            .select('inward_pass_id, quantity_accepted')
            .in('inward_pass_id', linkedInwardIds)
        : { data: [] as Array<Record<string, unknown>> };
    const inItems = (inItemsRes.data || []) as Array<Record<string, unknown>>;

    const dM = indexBy(depts);
    const pM = indexBy(profiles);
    const vM = indexBy(vendors);
    const opM = indexBy(purposes);
    const catM = indexBy(cats);
    const itM = indexBy(inTypes);

    const items = (itemsRes.data || []).map((oi) => {
      const cls = String(oi.movement_classification || 'returnable');
      const isRet = cls !== 'non_returnable';
      return {
        ...oi,
        movement_classification: cls,
        quantity_pending: isRet ? Math.max(0, Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0)) : 0,
        category_name: oi.asset_category_id ? catM.get(String(oi.asset_category_id))?.name ?? null : null,
        vendor_name: oi.vendor_id ? vM.get(String(oi.vendor_id))?.name ?? oi.destination_name ?? null : oi.destination_name ?? null,
        purpose_name: oi.purpose_name ?? (oi.purpose_id ? opM.get(String(oi.purpose_id))?.name ?? null : null),
      };
    });

    const totalReturnable = items
      .filter((i) => i.movement_classification !== 'non_returnable')
      .reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
    const totalNonReturnable = items
      .filter((i) => i.movement_classification === 'non_returnable')
      .reduce((s, i) => s + Number(i.quantity_outward || 0), 0);

    const pass = {
      ...passRaw,
      department_name: dM.get(String(passRaw.requesting_department_id))?.name ?? null,
      requested_by_name: pM.get(String(passRaw.requested_by))?.employee_name ?? null,
      vendor_name: passRaw.vendor_id ? vM.get(String(passRaw.vendor_id))?.name ?? null : null,
      purpose_name: opM.get(String(passRaw.purpose_id))?.name ?? null,
      approved_by_name: passRaw.approved_by ? pM.get(String(passRaw.approved_by))?.employee_name ?? null : null,
      security_verified_by_name: passRaw.security_verified_by
        ? pM.get(String(passRaw.security_verified_by))?.employee_name ?? null
        : null,
      has_returnable: totalReturnable > 0,
      has_non_returnable: totalNonReturnable > 0,
      total_returnable_qty: totalReturnable,
      total_non_returnable_qty: totalNonReturnable,
      total_expected_return_qty: totalReturnable,
    };

    const approvals = (appsRes.data || []).map((at) => ({
      ...at,
      approver_name: at.approver_id ? pM.get(String(at.approver_id))?.employee_name ?? null : null,
    }));

    const linkedInwards = (inPassesRes.data || []).map((igp) => {
      const total_accepted = inItems
        .filter((ii) => String(ii.inward_pass_id) === String(igp.id))
        .reduce((s, ii) => s + Number(ii.quantity_accepted || 0), 0);
      return {
        ...igp,
        inward_type_name: itM.get(String(igp.inward_type_id))?.name ?? null,
        received_by_name: pM.get(String(igp.received_by))?.employee_name ?? null,
        total_accepted,
      };
    });

    res.json({ pass, items, approvals, linkedInwards, attachments: docsRes.data || [] });
    return;
  }

  const pass = db
    .prepare(
      `SELECT ogp.*,
              d.name AS department_name,
              p.employee_name AS requested_by_name,
              v.name AS vendor_name,
              op.name AS purpose_name,
              ap.employee_name AS approved_by_name,
              sp.employee_name AS security_verified_by_name
       FROM outward_gate_passes ogp
       LEFT JOIN departments d ON d.id = ogp.requesting_department_id
       LEFT JOIN profiles p ON p.id = ogp.requested_by
       LEFT JOIN vendors v ON v.id = ogp.vendor_id
       LEFT JOIN outward_purposes op ON op.id = ogp.purpose_id
       LEFT JOIN profiles ap ON ap.id = ogp.approved_by
       LEFT JOIN profiles sp ON sp.id = ogp.security_verified_by
       WHERE ogp.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;

  if (!pass) {
    res.status(404).json({ error: 'Outward gate pass not found.' });
    return;
  }

  const items = db
    .prepare(
      `SELECT oi.*,
              COALESCE(oi.movement_classification, 'returnable') AS movement_classification,
              CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'non_returnable' THEN 0 ELSE MAX(0, oi.quantity_outward - oi.quantity_returned) END AS quantity_pending,
              ac.name AS category_name,
              COALESCE(iv.name, oi.destination_name) AS vendor_name,
              COALESCE(oi.purpose_name, iop.name) AS purpose_name
       FROM outward_gate_pass_items oi
       LEFT JOIN asset_categories ac ON ac.id = oi.asset_category_id
       LEFT JOIN vendors iv ON iv.id = oi.vendor_id
       LEFT JOIN outward_purposes iop ON iop.id = oi.purpose_id
       WHERE oi.outward_pass_id = ?`
    )
    .all(id) as Array<Record<string, unknown>>;

  const totalReturnable = items
    .filter((i) => i.movement_classification !== 'non_returnable')
    .reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
  const totalNonReturnable = items
    .filter((i) => i.movement_classification === 'non_returnable')
    .reduce((s, i) => s + Number(i.quantity_outward || 0), 0);

  const approvals = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       WHERE at.module = 'outward_gate_passes' AND at.record_id = ?
       ORDER BY at.step_sequence ASC`
    )
    .all(id);

  const linkedInwards = db
    .prepare(
      `SELECT igp.*, it.name AS inward_type_name, p.employee_name AS received_by_name,
              (SELECT COALESCE(SUM(ii.quantity_accepted), 0) FROM inward_gate_pass_items ii WHERE ii.inward_pass_id = igp.id) AS total_accepted
       FROM inward_gate_passes igp
       LEFT JOIN inward_types it ON it.id = igp.inward_type_id
       LEFT JOIN profiles p ON p.id = igp.received_by
       WHERE igp.reference_outward_pass_id = ?
       ORDER BY igp.inward_date DESC, igp.inward_time DESC`
    )
    .all(id);

  const attachments = db
    .prepare('SELECT * FROM asset_documents WHERE related_id = ? ORDER BY created_at DESC')
    .all(id);

  res.json({
    pass: {
      ...pass,
      has_returnable: totalReturnable > 0,
      has_non_returnable: totalNonReturnable > 0,
      total_returnable_qty: totalReturnable,
      total_non_returnable_qty: totalNonReturnable,
      total_expected_return_qty: totalReturnable,
    },
    items,
    approvals,
    linkedInwards,
    attachments,
  });
});

const outwardItemInputSchema = z.object({
  asset_id: z.string().optional().nullable(),
  asset_category_id: z.string().optional().nullable(),
  asset_code: z.string().optional().nullable(),
  asset_name: z.string().min(1),
  serial_number: z.string().optional().nullable(),
  quantity_outward: z.coerce.number().positive(),
  condition_before_outward: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
  movement_classification: z.enum(['returnable', 'non_returnable']).default('returnable'),
  vendor_id: z.string().optional().nullable(),
  destination_name: z.string().optional().nullable(),
  purpose_id: z.string().optional().nullable(),
  purpose_name: z.string().optional().nullable(),
  expected_return_date: z.string().optional().nullable(),
  expected_return_quantity: z.coerce.number().min(0).optional().nullable(),
  expected_return_remarks: z.string().optional().nullable(),
  non_returnable_purpose: z.string().optional().nullable(),
  non_returnable_reason: z.string().optional().nullable(),
  unit: z.string().optional().nullable(),
  estimated_value: z.coerce.number().min(0).optional().nullable(),
  book_value: z.coerce.number().min(0).optional().nullable(),
});

const createOutwardSchema = z.object({
  outward_date: z.string().min(1),
  requesting_department_id: z.string().min(1),
  vendor_id: z.string().optional().nullable(),
  destination_name: z.string().trim().min(2),
  destination_address: z.string().optional().nullable(),
  contact_person: z.string().optional().nullable(),
  mobile_number: z.string().optional().nullable(),
  purpose_id: z.string().min(1),
  expected_return_date: z.string().optional().nullable(),
  vehicle_number: z.string().optional().nullable(),
  challan_number: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
  attachment_ids: z.array(z.string()).optional(),
  items: z.array(outwardItemInputSchema).min(1),
});

gatePassesRouter.post('/outward', requirePermission('outward', 'create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createOutwardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid outward gate pass request.' });
    return;
  }
  const d = parsed.data;

  const supa = getSupabaseAdmin();
  const purposesMaster = supa
    ? await supaCachedSelect<{ id: string; code: string; name: string; requires_return: boolean }>(
        supa,
        'outward_purposes',
        'id, code, name, requires_return',
        60_000
      )
    : (db.prepare('SELECT id, code, name, requires_return FROM outward_purposes').all() as Array<{
        id: string;
        code: string;
        name: string;
        requires_return: number;
      }>);
  const purposeById = new Map(purposesMaster.map((p) => [String(p.id), p]));
  const headerPurpose = purposeById.get(d.purpose_id);

  // Validate per-item returnable/non-returnable rules
  for (const item of d.items) {
    const cls = item.movement_classification || 'returnable';
    if (cls === 'returnable') {
      const itemPurpose = item.purpose_id ? purposeById.get(item.purpose_id) : headerPurpose;
      const requiresReturn = itemPurpose ? Boolean(itemPurpose.requires_return) : true;
      const effReturnDate = item.expected_return_date || d.expected_return_date;
      if (requiresReturn && !effReturnDate) {
        res.status(400).json({
          error: `Expected Return Date is required for Returnable item '${item.asset_name}'.`,
        });
        return;
      }
      if (
        item.expected_return_quantity !== undefined &&
        item.expected_return_quantity !== null &&
        item.expected_return_quantity > item.quantity_outward
      ) {
        res.status(400).json({
          error: `Expected return quantity cannot exceed outward quantity for '${item.asset_name}'.`,
        });
        return;
      }
    } else {
      if (!item.non_returnable_purpose && !item.purpose_name && !headerPurpose?.name) {
        res.status(400).json({
          error: `Non-Returnable purpose is required for '${item.asset_name}'.`,
        });
        return;
      }
    }
  }

  const normalizedItems = d.items.map((item) => {
    const cls = item.movement_classification || 'returnable';
    const isRet = cls === 'returnable';
    const effPurposeId = item.purpose_id || d.purpose_id;
    const effPurposeObj = purposeById.get(effPurposeId);
    const effPurposeName = isRet
      ? item.purpose_name || effPurposeObj?.name || 'Returnable Movement'
      : item.non_returnable_purpose || item.purpose_name || effPurposeObj?.name || 'Permanent External Movement';
    const expRetQty = isRet
      ? item.expected_return_quantity !== undefined && item.expected_return_quantity !== null
        ? Number(item.expected_return_quantity)
        : Number(item.quantity_outward)
      : 0;
    return {
      ...item,
      movement_classification: cls,
      vendor_id: item.vendor_id || d.vendor_id || null,
      destination_name: item.destination_name || d.destination_name,
      purpose_id: effPurposeId,
      purpose_name: effPurposeName,
      expected_return_date: isRet ? item.expected_return_date || d.expected_return_date || null : null,
      expected_return_quantity: expRetQty,
      expected_return_remarks: isRet ? item.expected_return_remarks || null : null,
      non_returnable_purpose: isRet ? null : item.non_returnable_purpose || effPurposeName,
      non_returnable_reason: isRet ? null : item.non_returnable_reason || item.remarks || null,
      unit: item.unit || 'Nos',
      estimated_value: Number(item.estimated_value || 0),
      book_value: Number(item.book_value || 0),
    };
  });

  const retItems = normalizedItems.filter((i) => i.movement_classification === 'returnable');
  const nonRetItems = normalizedItems.filter((i) => i.movement_classification === 'non_returnable');
  const hasReturnable = retItems.length > 0;
  const hasNonReturnable = nonRetItems.length > 0;
  const totalRetQty = retItems.reduce((s, i) => s + Number(i.quantity_outward), 0);
  const totalNonRetQty = nonRetItems.reduce((s, i) => s + Number(i.quantity_outward), 0);
  const totalExpRetQty = retItems.reduce((s, i) => s + Number(i.expected_return_quantity), 0);
  const needsDisposalGovernance = nonRetItems.some((i) =>
    Boolean(i.asset_id) &&
    ['disposal', 'sale', 'donation', 'scrap', 'write-off', 'writeoff'].some((kw) =>
      String(i.non_returnable_purpose || i.purpose_name || '').toLowerCase().includes(kw)
    )
  );
  const headerExpectedReturn =
    d.expected_return_date ||
    retItems
      .map((i) => i.expected_return_date)
      .filter(Boolean)
      .sort()[0] ||
    null;

  if (supa) {
    const passId = crypto.randomUUID();
    const passNumber = await supaGenerateDocumentNumber(supa, 'OUTWARD');
    const { count } = await supa.from('outward_gate_passes').select('*', { count: 'exact', head: true });
    const requestNumber = `REQ-OUT-${String((count ?? 0) + 1).padStart(4, '0')}`;

    const basePass = {
      id: passId,
      pass_number: passNumber,
      request_number: requestNumber,
      request_date: todayDateIst(),
      outward_date: d.outward_date,
      requesting_department_id: d.requesting_department_id,
      requested_by: req.user!.id,
      vendor_id: d.vendor_id || null,
      destination_name: d.destination_name,
      destination_address: d.destination_address || null,
      contact_person: d.contact_person || null,
      mobile_number: d.mobile_number || null,
      purpose_id: d.purpose_id,
      expected_return_date: hasReturnable ? headerExpectedReturn : null,
      vehicle_number: d.vehicle_number || null,
      challan_number: d.challan_number || null,
      remarks: d.remarks || null,
      approval_status: 'Pending Approval',
      return_status: hasReturnable ? 'Approval Pending' : 'Non-Returnable',
      has_returnable: hasReturnable,
      has_non_returnable: hasNonReturnable,
      total_returnable_qty: totalRetQty,
      total_non_returnable_qty: totalNonRetQty,
      total_expected_return_qty: totalExpRetQty,
    };

    const { error: passErr } = await supa
      .from('outward_gate_passes')
      .insert({ ...basePass, current_approval_step: 1 });
    if (passErr) {
      res.status(500).json({ error: passErr.message });
      return;
    }

    const { error: itemErr } = await supa.from('outward_gate_pass_items').insert(
      normalizedItems.map((item) => ({
        id: crypto.randomUUID(),
        outward_pass_id: passId,
        asset_id: item.asset_id || null,
        asset_category_id: item.asset_category_id || null,
        asset_code: item.asset_code || null,
        asset_name: item.asset_name,
        serial_number: item.serial_number || null,
        quantity_outward: item.quantity_outward,
        quantity_returned: 0,
        condition_before_outward: item.condition_before_outward || 'Good',
        remarks: item.remarks || null,
        movement_classification: item.movement_classification,
        vendor_id: item.vendor_id,
        destination_name: item.destination_name,
        purpose_id: item.purpose_id,
        purpose_name: item.purpose_name,
        expected_return_date: item.expected_return_date,
        expected_return_quantity: item.expected_return_quantity,
        expected_return_remarks: item.expected_return_remarks,
        non_returnable_purpose: item.non_returnable_purpose,
        non_returnable_reason: item.non_returnable_reason,
        unit: item.unit,
        estimated_value: item.estimated_value,
        book_value: item.book_value,
        lifecycle_status: 'Pending Approval',
      }))
    );
    if (itemErr) {
      await supa.from('outward_gate_passes').delete().eq('id', passId);
      res.status(500).json({ error: itemErr.message });
      return;
    }

    // Link uploaded documents if provided
    if (d.attachment_ids && d.attachment_ids.length > 0) {
      await supa
        .from('asset_documents')
        .update({ related_module: 'outward_gate_passes', related_id: passId })
        .in('id', d.attachment_ids);
    }

    // Mark Non-Returnable Fixed Assets as Pending Disposal Approval without deleting them
    const nonRetFixedAssetIds = Array.from(
      new Set(nonRetItems.map((i) => i.asset_id).filter(Boolean).map(String))
    );
    if (nonRetFixedAssetIds.length > 0) {
      const assetStatuses = await supaCachedSelect<{ id: string; code: string }>(
        supa,
        'asset_statuses',
        'id, code',
        60_000
      );
      const pndDisp = assetStatuses.find((s) => s.code === 'PND_DISP');
      if (pndDisp) {
        await supa
          .from('assets')
          .update({ status_id: pndDisp.id, updated_at: nowIsoIst() })
          .in('id', nonRetFixedAssetIds);
      }
    }

    const [workflows, steps, roles, depts] = await Promise.all([
      supaCachedSelect<Record<string, unknown>>(supa, 'approval_workflows', '*', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'approval_steps', '*', 30_000, 'sequence_number', true),
      supaCachedSelect<Record<string, unknown>>(supa, 'roles', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
    ]);
    const roleM = indexBy(roles);
    const deptName = String(depts.find((dp) => String(dp.id) === d.requesting_department_id)?.name || '');
    const itemCategoryIds = new Set(d.items.map((it) => it.asset_category_id).filter(Boolean) as string[]);
    const matchingWorkflows = workflows
      .filter((w) => {
        if (w.movement_type !== 'Outward' || w.is_active === false) return false;
        if (w.department_id && String(w.department_id) !== d.requesting_department_id) return false;
        if (w.asset_category_id && !itemCategoryIds.has(String(w.asset_category_id))) return false;
        return true;
      })
      .sort((a, b) => {
        const score = (w: Record<string, unknown>) =>
          (w.department_id ? 2 : 0) + (w.asset_category_id ? 1 : 0);
        return score(b) - score(a);
      });
    const activeWf = matchingWorkflows[0];
    const wfSteps = activeWf
      ? steps
          .filter((s) => String(s.workflow_id) === String(activeWf.id) && s.is_active !== false)
          .map((s) => ({
            sequence_number: Number(s.sequence_number),
            role_name: String(roleM.get(String(s.approver_role_id))?.name || ''),
          }))
          .filter((s) => s.role_name && s.role_name !== 'Security Gate Operator')
      : [];

    let approvalSteps =
      wfSteps.length > 0
        ? wfSteps
        : [
            { sequence_number: 1, role_name: 'Department HOD' },
            { sequence_number: 2, role_name: 'Biomedical Department' },
            { sequence_number: 3, role_name: 'Administration Department' },
            { sequence_number: 4, role_name: 'Security Supervisor' },
          ];

    if (needsDisposalGovernance && !approvalSteps.some((s) => s.role_name === 'Accounts Department')) {
      const insertAt = Math.max(1, approvalSteps.length - 1);
      approvalSteps = [
        ...approvalSteps.slice(0, insertAt),
        { sequence_number: insertAt + 1, role_name: 'Accounts Department' },
        ...approvalSteps.slice(insertAt),
      ].map((s, idx) => ({ ...s, sequence_number: idx + 1 }));
    }

    await Promise.all([
      supa.from('approval_transactions').insert(
        approvalSteps.map((st) => ({
          id: crypto.randomUUID(),
          module: 'outward_gate_passes',
          record_id: passId,
          step_sequence: st.sequence_number,
          approver_role_name: st.role_name,
          decision: 'Pending',
        }))
      ),
      supaCreateNotification(supa, {
        recipientRole: approvalSteps[0]?.role_name || 'Department HOD',
        type: 'Approval Alert',
        title: `New Outward Request: ${passNumber}`,
        message: `${req.user!.employee_name} requested outward (${totalRetQty} Returnable, ${totalNonRetQty} Non-Returnable) to ${d.destination_name}.`,
        module: 'approvals',
        recordId: passId,
      }),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'OUTWARD_PASS_CREATED',
        module: 'Outward Gate Pass',
        recordId: passId,
        newValue: {
          pass_number: passNumber,
          destination: d.destination_name,
          returnable_qty: totalRetQty,
          non_returnable_qty: totalNonRetQty,
        },
        ipAddress: req.ip,
      }),
    ]);

    const emailItems: EmailEventItem[] = normalizedItems.map((it) => ({
      asset_name: it.asset_name,
      asset_code: it.asset_code,
      quantity: it.quantity_outward,
      classification: it.movement_classification,
      purpose: it.purpose_name,
      destination: it.destination_name,
      expected_return_date: it.expected_return_date,
      estimated_value: it.estimated_value,
    }));

    await enqueueEmailEvent({
      eventKey: 'outward_created',
      eventTitle: 'New Outward Gate Pass Submitted',
      relatedModule: 'outward_gate_passes',
      relatedId: passId,
      passNumber,
      departmentId: d.requesting_department_id,
      departmentName: deptName,
      requesterId: req.user!.id,
      vendorId: d.vendor_id || null,
      destinationName: d.destination_name,
      statusText: 'Pending Level 1 Approval',
      summaryMessage: `${req.user!.employee_name} submitted Outward Gate Pass ${passNumber} with ${totalRetQty} Returnable and ${totalNonRetQty} Non-Returnable unit(s).`,
      remarksText: d.remarks,
      items: emailItems,
    });

    await enqueueEmailEvent({
      eventKey: 'outward_approval_required',
      eventTitle: 'Action Required: Outward Gate Pass Approval',
      relatedModule: 'outward_gate_passes',
      relatedId: passId,
      passNumber,
      departmentId: d.requesting_department_id,
      departmentName: deptName,
      requesterId: req.user!.id,
      vendorId: d.vendor_id || null,
      destinationName: d.destination_name,
      statusText: `Awaiting Step 1 (${approvalSteps[0]?.role_name || 'Department HOD'})`,
      summaryMessage: `Please review item classifications and quantities for Outward Gate Pass ${passNumber} before approving.`,
      stepRoleNames: [approvalSteps[0]?.role_name || 'Department HOD'],
      items: emailItems,
    });

    invalidateDashboardCache();
    res.status(201).json({ id: passId, pass_number: passNumber, request_number: requestNumber });
    return;
  }

  const passId = crypto.randomUUID();
  const passNumber = generateDocumentNumber('OUTWARD');
  const reqCount = db.prepare('SELECT COUNT(*) as cnt FROM outward_gate_passes').get() as { cnt: number };
  const requestNumber = `REQ-OUT-${String(reqCount.cnt + 1).padStart(4, '0')}`;
  const deptRow = db.prepare('SELECT name FROM departments WHERE id = ?').get(d.requesting_department_id) as
    | { name: string }
    | undefined;
  let firstStepRole = 'Department HOD';

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO outward_gate_passes (
        id, pass_number, request_number, request_date, outward_date,
        requesting_department_id, requested_by, vendor_id, destination_name,
        destination_address, contact_person, mobile_number, purpose_id,
        expected_return_date, vehicle_number, challan_number, remarks,
        approval_status, current_approval_step, return_status,
        has_returnable, has_non_returnable, total_returnable_qty, total_non_returnable_qty, total_expected_return_qty
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval', 1, ?, ?, ?, ?, ?, ?)`
    ).run(
      passId,
      passNumber,
      requestNumber,
      todayDateIst(),
      d.outward_date,
      d.requesting_department_id,
      req.user!.id,
      d.vendor_id || null,
      d.destination_name,
      d.destination_address || null,
      d.contact_person || null,
      d.mobile_number || null,
      d.purpose_id,
      hasReturnable ? headerExpectedReturn : null,
      d.vehicle_number || null,
      d.challan_number || null,
      d.remarks || null,
      hasReturnable ? 'Approval Pending' : 'Non-Returnable',
      hasReturnable ? 1 : 0,
      hasNonReturnable ? 1 : 0,
      totalRetQty,
      totalNonRetQty,
      totalExpRetQty
    );

    const itemStmt = db.prepare(
      `INSERT INTO outward_gate_pass_items (
        id, outward_pass_id, asset_id, asset_category_id, asset_code, asset_name,
        serial_number, quantity_outward, quantity_returned, condition_before_outward, remarks,
        movement_classification, vendor_id, destination_name, purpose_id, purpose_name,
        expected_return_date, expected_return_quantity, expected_return_remarks,
        non_returnable_purpose, non_returnable_reason, unit, estimated_value, book_value, lifecycle_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval')`
    );

    for (const item of normalizedItems) {
      itemStmt.run(
        crypto.randomUUID(),
        passId,
        item.asset_id || null,
        item.asset_category_id || null,
        item.asset_code || null,
        item.asset_name,
        item.serial_number || null,
        item.quantity_outward,
        item.condition_before_outward || 'Good',
        item.remarks || null,
        item.movement_classification,
        item.vendor_id,
        item.destination_name,
        item.purpose_id,
        item.purpose_name,
        item.expected_return_date,
        item.expected_return_quantity,
        item.expected_return_remarks,
        item.non_returnable_purpose,
        item.non_returnable_reason,
        item.unit,
        item.estimated_value,
        item.book_value
      );
    }

    if (d.attachment_ids && d.attachment_ids.length > 0) {
      const linkDoc = db.prepare("UPDATE asset_documents SET related_module = 'outward_gate_passes', related_id = ? WHERE id = ?");
      for (const docId of d.attachment_ids) linkDoc.run(passId, docId);
    }

    const nonRetFixedAssetIds = Array.from(
      new Set(nonRetItems.map((i) => i.asset_id).filter(Boolean).map(String))
    );
    if (nonRetFixedAssetIds.length > 0) {
      const pndDisp = db.prepare("SELECT id FROM asset_statuses WHERE code='PND_DISP'").get() as
        | { id: string }
        | undefined;
      if (pndDisp) {
        const updAsset = db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?');
        for (const aid of nonRetFixedAssetIds) updAsset.run(pndDisp.id, nowIsoIst(), aid);
      }
    }

    const itemCategoryIds = new Set(d.items.map((it) => it.asset_category_id).filter(Boolean) as string[]);
    const allOutWfs = db
      .prepare("SELECT * FROM approval_workflows WHERE movement_type = 'Outward' AND is_active = 1")
      .all() as Array<Record<string, unknown>>;
    const matchedWf = allOutWfs
      .filter((w) => {
        if (w.department_id && String(w.department_id) !== d.requesting_department_id) return false;
        if (w.asset_category_id && !itemCategoryIds.has(String(w.asset_category_id))) return false;
        return true;
      })
      .sort((a, b) => {
        const score = (w: Record<string, unknown>) =>
          (w.department_id ? 2 : 0) + (w.asset_category_id ? 1 : 0);
        return score(b) - score(a);
      })[0];

    const steps = matchedWf
      ? (db
          .prepare(
            `SELECT s.sequence_number, r.name AS role_name
             FROM approval_steps s
             JOIN roles r ON r.id = s.approver_role_id
             WHERE s.workflow_id = ? AND s.is_active = 1
             ORDER BY s.sequence_number ASC`
          )
          .all(String(matchedWf.id)) as Array<{ sequence_number: number; role_name: string }>)
      : [];

    let approvalSteps =
      steps.length > 0
        ? steps.filter((s) => s.role_name !== 'Security Gate Operator')
        : [
            { sequence_number: 1, role_name: 'Department HOD' },
            { sequence_number: 2, role_name: 'Biomedical Department' },
            { sequence_number: 3, role_name: 'Administration Department' },
            { sequence_number: 4, role_name: 'Security Supervisor' },
          ];

    if (needsDisposalGovernance && !approvalSteps.some((s) => s.role_name === 'Accounts Department')) {
      const insertAt = Math.max(1, approvalSteps.length - 1);
      approvalSteps = [
        ...approvalSteps.slice(0, insertAt),
        { sequence_number: insertAt + 1, role_name: 'Accounts Department' },
        ...approvalSteps.slice(insertAt),
      ].map((s, idx) => ({ ...s, sequence_number: idx + 1 }));
    }

    firstStepRole = approvalSteps[0]?.role_name || 'Department HOD';

    const appStmt = db.prepare(
      `INSERT INTO approval_transactions (id, module, record_id, step_sequence, approver_role_name, decision)
       VALUES (?, 'outward_gate_passes', ?, ?, ?, 'Pending')`
    );
    for (const st of approvalSteps) {
      appStmt.run(crypto.randomUUID(), passId, st.sequence_number, st.role_name);
    }

    createNotification({
      recipientRole: firstStepRole,
      type: 'Approval Alert',
      title: `New Outward Request: ${passNumber}`,
      message: `${req.user!.employee_name} requested outward (${totalRetQty} Returnable, ${totalNonRetQty} Non-Returnable) to ${d.destination_name}.`,
      module: 'approvals',
      recordId: passId,
    });

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'OUTWARD_PASS_CREATED',
      module: 'Outward Gate Pass',
      recordId: passId,
      newValue: {
        pass_number: passNumber,
        destination: d.destination_name,
        returnable_qty: totalRetQty,
        non_returnable_qty: totalNonRetQty,
      },
      ipAddress: req.ip,
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create outward gate pass.' });
    return;
  }

  const emailItems: EmailEventItem[] = normalizedItems.map((it) => ({
    asset_name: it.asset_name,
    asset_code: it.asset_code,
    quantity: it.quantity_outward,
    classification: it.movement_classification,
    purpose: it.purpose_name,
    destination: it.destination_name,
    expected_return_date: it.expected_return_date,
    estimated_value: it.estimated_value,
  }));

  await enqueueEmailEvent({
    eventKey: 'outward_created',
    eventTitle: 'New Outward Gate Pass Submitted',
    relatedModule: 'outward_gate_passes',
    relatedId: passId,
    passNumber,
    departmentId: d.requesting_department_id,
    departmentName: deptRow?.name || 'Department',
    requesterId: req.user!.id,
    vendorId: d.vendor_id || null,
    destinationName: d.destination_name,
    statusText: 'Pending Level 1 Approval',
    summaryMessage: `${req.user!.employee_name} submitted Outward Gate Pass ${passNumber} with ${totalRetQty} Returnable and ${totalNonRetQty} Non-Returnable unit(s).`,
    remarksText: d.remarks,
    items: emailItems,
  });

  await enqueueEmailEvent({
    eventKey: 'outward_approval_required',
    eventTitle: 'Action Required: Outward Gate Pass Approval',
    relatedModule: 'outward_gate_passes',
    relatedId: passId,
    passNumber,
    departmentId: d.requesting_department_id,
    departmentName: deptRow?.name || 'Department',
    requesterId: req.user!.id,
    vendorId: d.vendor_id || null,
    destinationName: d.destination_name,
    statusText: `Awaiting Step 1 (${firstStepRole})`,
    summaryMessage: `Please review item classifications and quantities for Outward Gate Pass ${passNumber} before approving.`,
    stepRoleNames: [firstStepRole],
    items: emailItems,
  });

  res.status(201).json({ id: passId, pass_number: passNumber, request_number: requestNumber });
});

// Security Gate Outward Verification (Cannot modify approved quantities)
const secVerifySchema = z.object({
  vehicle_number: z.string().trim().min(2),
  driver_name: z.string().trim().min(2),
  driver_mobile: z.string().optional().nullable(),
  security_remarks: z.string().optional().nullable(),
  verified_items: z
    .array(
      z.object({
        id: z.string().min(1),
        verified_qty: z.coerce.number().min(0),
        serial_confirmed: z.boolean().optional(),
        remarks: z.string().optional().nullable(),
      })
    )
    .optional(),
});

gatePassesRouter.post(
  '/outward/:id/security-verify',
  requirePermission('security_gate', 'verify'),
  async (req: AuthenticatedRequest, res) => {
    const { id } = req.params;
    const parsed = secVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Vehicle number and Driver name are required for gate dispatch.' });
      return;
    }

    const supa = getSupabaseAdmin();
    if (supa) {
      const [{ data: pass }, { data: passItemsRaw }] = await Promise.all([
        supa.from('outward_gate_passes').select('*').eq('id', id).maybeSingle(),
        supa.from('outward_gate_pass_items').select('*').eq('outward_pass_id', id),
      ]);
      if (!pass) {
        res.status(404).json({ error: 'Outward pass not found.' });
        return;
      }
      if (pass.approval_status !== 'Approved') {
        res.status(403).json({
          error: `Physical outward movement blocked: pass status is '${pass.approval_status}'. Mandatory approvals must be completed first.`,
        });
        return;
      }

      const passItems = (passItemsRaw || []) as Array<Record<string, unknown>>;
      if (parsed.data.verified_items && parsed.data.verified_items.length > 0) {
        const vMap = new Map(parsed.data.verified_items.map((vi) => [vi.id, vi]));
        for (const it of passItems) {
          const vi = vMap.get(String(it.id));
          if (!vi) {
            res.status(400).json({
              error: `All items must be physically verified at Security Gate. Missing '${it.asset_name}'.`,
            });
            return;
          }
          if (Number(vi.verified_qty) !== Number(it.quantity_outward)) {
            res.status(400).json({
              error: `Quantity mismatch blocked for '${it.asset_name}': Gate verified (${vi.verified_qty}) does not match approved quantity (${it.quantity_outward}). Amendment required before dispatch.`,
            });
            return;
          }
        }
      }

      const hasReturnable = passItems.some((it) => String(it.movement_classification || 'returnable') !== 'non_returnable');
      const hasNonReturnable = passItems.some((it) => String(it.movement_classification || 'returnable') === 'non_returnable');

      const now = nowIsoIst();
      const { error } = await supa
        .from('outward_gate_passes')
        .update({
          approval_status: 'Approved & Dispatched',
          security_verified_by: req.user!.id,
          security_verified_at: now,
          actual_outward_at: now,
          vehicle_number: parsed.data.vehicle_number,
          driver_name: parsed.data.driver_name,
          driver_mobile: parsed.data.driver_mobile || null,
          security_remarks: parsed.data.security_remarks || 'Physically verified at hospital security gate',
          return_status: hasReturnable ? 'Outward Active' : 'Non-Returnable',
          updated_at: now,
        })
        .eq('id', id);
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }

      // Stamp item dispatch audit fields
      for (const it of passItems) {
        const cls = String(it.movement_classification || 'returnable');
        await supa
          .from('outward_gate_pass_items')
          .update({
            actual_dispatched_quantity: Number(it.quantity_outward),
            actual_dispatch_date: now,
            lifecycle_status: cls === 'non_returnable' ? 'Permanently Dispatched' : 'Outward Dispatched',
          })
          .eq('id', String(it.id));
      }

      const [assetStatuses, depts] = await Promise.all([
        supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000),
        supaCachedSelect<{ id: string; name: string }>(supa, 'departments', 'id, name', 60_000),
      ]);
      const statIdByCode = new Map(assetStatuses.map((s) => [s.code, s.id]));

      for (const it of passItems) {
        if (!it.asset_id) continue;
        const cls = String(it.movement_classification || 'returnable');
        const targetCode =
          cls === 'non_returnable'
            ? mapNonReturnableStatusCode(String(it.non_returnable_purpose || it.purpose_name || ''))
            : 'OUT';
        const targetStatusId = statIdByCode.get(targetCode) || statIdByCode.get('OUT');
        if (targetStatusId) {
          await supa
            .from('assets')
            .update({ status_id: targetStatusId, updated_at: now })
            .eq('id', String(it.asset_id));
        }
      }

      await Promise.all([
        supaCreateNotification(supa, {
          recipientUserId: String(pass.requested_by),
          type: 'Physical Outward',
          title: `Gate Dispatched: ${pass.pass_number}`,
          message: `Verified at Security Gate by ${req.user!.employee_name} (Vehicle: ${parsed.data.vehicle_number}).`,
          module: 'outward',
          recordId: id,
        }),
        supaWriteAuditLog(supa, {
          userId: req.user!.id,
          username: req.user!.username,
          action: 'SECURITY_GATE_OUTWARD_VERIFIED',
          module: 'Security Gate',
          recordId: id,
          newValue: { ...parsed.data, has_returnable: hasReturnable, has_non_returnable: hasNonReturnable },
          ipAddress: req.ip,
        }),
      ]);

      const deptName = depts.find((dp) => dp.id === String(pass.requesting_department_id))?.name || 'Department';
      const emailItems: EmailEventItem[] = passItems.map((it) => ({
        asset_name: String(it.asset_name),
        asset_code: it.asset_code ? String(it.asset_code) : null,
        quantity: Number(it.quantity_outward || 0),
        classification: String(it.movement_classification || 'returnable') === 'non_returnable' ? 'non_returnable' : 'returnable',
        purpose: String(it.non_returnable_purpose || it.purpose_name || ''),
        destination: String(it.destination_name || pass.destination_name || ''),
        expected_return_date: it.expected_return_date ? String(it.expected_return_date) : pass.expected_return_date ? String(pass.expected_return_date) : null,
      }));

      await enqueueEmailEvent({
        eventKey: 'outward_dispatched',
        eventTitle: 'Security Gate Outward Dispatch Confirmed',
        relatedModule: 'outward_gate_passes',
        relatedId: id,
        passNumber: String(pass.pass_number),
        departmentId: String(pass.requesting_department_id),
        departmentName: deptName,
        requesterId: String(pass.requested_by),
        vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
        destinationName: String(pass.destination_name || ''),
        statusText: `Dispatched (Vehicle ${parsed.data.vehicle_number}, Driver ${parsed.data.driver_name})`,
        summaryMessage: `Security Gate Operator ${req.user!.employee_name} physically verified and dispatched Gate Pass ${pass.pass_number}.`,
        remarksText: parsed.data.security_remarks,
        items: emailItems,
      });

      if (hasNonReturnable) {
        await enqueueEmailEvent({
          eventKey: 'non_returnable_dispatched',
          eventTitle: 'Non-Returnable Items Permanently Dispatched',
          relatedModule: 'outward_gate_passes',
          relatedId: id,
          passNumber: String(pass.pass_number),
          departmentId: String(pass.requesting_department_id),
          departmentName: deptName,
          requesterId: String(pass.requested_by),
          vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
          destinationName: String(pass.destination_name || ''),
          statusText: 'Permanently Dispatched (No Return Expected)',
          summaryMessage: `Non-Returnable items on Gate Pass ${pass.pass_number} were permanently dispatched and asset lifecycle records updated without deletion.`,
          items: emailItems.filter((x) => x.classification === 'non_returnable'),
        });
      }

      invalidateDashboardCache();
      res.json({ message: `Outward pass ${pass.pass_number} physically verified and dispatched.` });
      return;
    }

    const pass = db.prepare('SELECT * FROM outward_gate_passes WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!pass) {
      res.status(404).json({ error: 'Outward pass not found.' });
      return;
    }
    if (pass.approval_status !== 'Approved') {
      res.status(403).json({
        error: `Physical outward movement blocked: pass status is '${pass.approval_status}'. Mandatory approvals must be completed first.`,
      });
      return;
    }

    const passItems = db
      .prepare('SELECT * FROM outward_gate_pass_items WHERE outward_pass_id = ?')
      .all(id) as Array<Record<string, unknown>>;

    if (parsed.data.verified_items && parsed.data.verified_items.length > 0) {
      const vMap = new Map(parsed.data.verified_items.map((vi) => [vi.id, vi]));
      for (const it of passItems) {
        const vi = vMap.get(String(it.id));
        if (!vi) {
          res.status(400).json({
            error: `All items must be physically verified at Security Gate. Missing '${it.asset_name}'.`,
          });
          return;
        }
        if (Number(vi.verified_qty) !== Number(it.quantity_outward)) {
          res.status(400).json({
            error: `Quantity mismatch blocked for '${it.asset_name}': Gate verified (${vi.verified_qty}) does not match approved quantity (${it.quantity_outward}). Amendment required before dispatch.`,
          });
          return;
        }
      }
    }

    const hasReturnable = passItems.some((it) => String(it.movement_classification || 'returnable') !== 'non_returnable');
    const hasNonReturnable = passItems.some((it) => String(it.movement_classification || 'returnable') === 'non_returnable');
    const statuses = db.prepare('SELECT id, code FROM asset_statuses').all() as Array<{ id: string; code: string }>;
    const statIdByCode = new Map(statuses.map((s) => [s.code, s.id]));
    const now = nowIsoIst();

    db.exec('BEGIN');
    try {
      db.prepare(
        `UPDATE outward_gate_passes
         SET approval_status = 'Approved & Dispatched',
             security_verified_by = ?,
             security_verified_at = ?,
             actual_outward_at = ?,
             vehicle_number = ?,
             driver_name = ?,
             driver_mobile = ?,
             security_remarks = ?,
             return_status = ?,
             updated_at = ?
         WHERE id = ?`
      ).run(
        req.user!.id,
        now,
        now,
        parsed.data.vehicle_number,
        parsed.data.driver_name,
        parsed.data.driver_mobile || null,
        parsed.data.security_remarks || 'Physically verified at hospital security gate',
        hasReturnable ? 'Outward Active' : 'Non-Returnable',
        now,
        id
      );

      const updItem = db.prepare(
        'UPDATE outward_gate_pass_items SET actual_dispatched_quantity = ?, actual_dispatch_date = ?, lifecycle_status = ? WHERE id = ?'
      );
      const updAsset = db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?');

      for (const it of passItems) {
        const cls = String(it.movement_classification || 'returnable');
        updItem.run(
          Number(it.quantity_outward),
          now,
          cls === 'non_returnable' ? 'Permanently Dispatched' : 'Outward Dispatched',
          String(it.id)
        );
        if (it.asset_id) {
          const targetCode =
            cls === 'non_returnable'
              ? mapNonReturnableStatusCode(String(it.non_returnable_purpose || it.purpose_name || ''))
              : 'OUT';
          const targetStatusId = statIdByCode.get(targetCode) || statIdByCode.get('OUT');
          if (targetStatusId) {
            updAsset.run(targetStatusId, now, String(it.asset_id));
          }
        }
      }

      createNotification({
        recipientUserId: String(pass.requested_by),
        type: 'Physical Outward',
        title: `Gate Dispatched: ${pass.pass_number}`,
        message: `Verified at Security Gate by ${req.user!.employee_name} (Vehicle: ${parsed.data.vehicle_number}).`,
        module: 'outward',
        recordId: id,
      });

      writeAuditLog({
        userId: req.user!.id,
        username: req.user!.username,
        action: 'SECURITY_GATE_OUTWARD_VERIFIED',
        module: 'Security Gate',
        recordId: id,
        newValue: { ...parsed.data, has_returnable: hasReturnable, has_non_returnable: hasNonReturnable },
        ipAddress: req.ip,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Verification failed.' });
      return;
    }

    const deptRow = db.prepare('SELECT name FROM departments WHERE id = ?').get(String(pass.requesting_department_id)) as
      | { name: string }
      | undefined;
    const emailItems: EmailEventItem[] = passItems.map((it) => ({
      asset_name: String(it.asset_name),
      asset_code: it.asset_code ? String(it.asset_code) : null,
      quantity: Number(it.quantity_outward || 0),
      classification: String(it.movement_classification || 'returnable') === 'non_returnable' ? 'non_returnable' : 'returnable',
      purpose: String(it.non_returnable_purpose || it.purpose_name || ''),
      destination: String(it.destination_name || pass.destination_name || ''),
      expected_return_date: it.expected_return_date ? String(it.expected_return_date) : pass.expected_return_date ? String(pass.expected_return_date) : null,
    }));

    await enqueueEmailEvent({
      eventKey: 'outward_dispatched',
      eventTitle: 'Security Gate Outward Dispatch Confirmed',
      relatedModule: 'outward_gate_passes',
      relatedId: id,
      passNumber: String(pass.pass_number),
      departmentId: String(pass.requesting_department_id),
      departmentName: deptRow?.name || 'Department',
      requesterId: String(pass.requested_by),
      vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
      destinationName: String(pass.destination_name || ''),
      statusText: `Dispatched (Vehicle ${parsed.data.vehicle_number}, Driver ${parsed.data.driver_name})`,
      summaryMessage: `Security Gate Operator ${req.user!.employee_name} physically verified and dispatched Gate Pass ${pass.pass_number}.`,
      remarksText: parsed.data.security_remarks,
      items: emailItems,
    });

    if (hasNonReturnable) {
      await enqueueEmailEvent({
        eventKey: 'non_returnable_dispatched',
        eventTitle: 'Non-Returnable Items Permanently Dispatched',
        relatedModule: 'outward_gate_passes',
        relatedId: id,
        passNumber: String(pass.pass_number),
        departmentId: String(pass.requesting_department_id),
        departmentName: deptRow?.name || 'Department',
        requesterId: String(pass.requested_by),
        vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
        destinationName: String(pass.destination_name || ''),
        statusText: 'Permanently Dispatched (No Return Expected)',
        summaryMessage: `Non-Returnable items on Gate Pass ${pass.pass_number} were permanently dispatched and asset lifecycle records updated without deletion.`,
        items: emailItems.filter((x) => x.classification === 'non_returnable'),
      });
    }

    res.json({ message: `Outward pass ${pass.pass_number} physically verified and dispatched.` });
  }
);

// ============================================================================
// INWARD GATE PASSES & PARTIAL RETURN RECONCILIATION (§9)
// ============================================================================
gatePassesRouter.get('/inward', requirePermission('inward', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: passesRows }, { data: itemsRows }, inTypes, vendors, depts, locs, profiles] = await Promise.all([
      supa.from('inward_gate_passes').select('*').order('created_at', { ascending: false }),
      supa
        .from('inward_gate_pass_items')
        .select('inward_pass_id, quantity_received, quantity_accepted, quantity_rejected'),
      supaCachedSelect<Record<string, unknown>>(supa, 'inward_types', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
    ]);
    const passes = (passesRows || []) as Array<Record<string, unknown>>;
    const items = (itemsRows || []) as Array<Record<string, unknown>>;
    const refOutIds = Array.from(
      new Set(passes.map((igp) => igp.reference_outward_pass_id).filter(Boolean).map(String))
    );
    const outPassesRes =
      refOutIds.length > 0
        ? await supa.from('outward_gate_passes').select('id, pass_number').in('id', refOutIds)
        : { data: [] as Array<Record<string, unknown>> };

    const itM = indexBy(inTypes);
    const vM = indexBy(vendors);
    const dM = indexBy(depts);
    const lM = indexBy(locs);
    const pM = indexBy(profiles);
    const outM = indexBy((outPassesRes.data || []) as Array<Record<string, unknown>>);

    const enriched = passes.map((igp) => {
      const pItems = items.filter((ii) => String(ii.inward_pass_id) === String(igp.id));
      return {
        ...igp,
        inward_type_name: itM.get(String(igp.inward_type_id))?.name ?? null,
        vendor_name: igp.vendor_id ? vM.get(String(igp.vendor_id))?.name ?? null : null,
        department_name: dM.get(String(igp.receiving_department_id))?.name ?? null,
        location_name: igp.receiving_location_id ? lM.get(String(igp.receiving_location_id))?.name ?? null : null,
        received_by_name: pM.get(String(igp.received_by))?.employee_name ?? null,
        security_verified_by_name: igp.security_verified_by
          ? pM.get(String(igp.security_verified_by))?.employee_name ?? null
          : null,
        approved_by_name: igp.approved_by ? pM.get(String(igp.approved_by))?.employee_name ?? null : null,
        reference_outward_pass_number: igp.reference_outward_pass_id
          ? outM.get(String(igp.reference_outward_pass_id))?.pass_number ?? null
          : null,
        total_received: pItems.reduce((s, i) => s + Number(i.quantity_received || 0), 0),
        total_accepted: pItems.reduce((s, i) => s + Number(i.quantity_accepted || 0), 0),
        total_rejected: pItems.reduce((s, i) => s + Number(i.quantity_rejected || 0), 0),
      };
    });

    res.json({ passes: enriched });
    return;
  }

  const passes = db
    .prepare(
      `SELECT igp.*,
              it.name AS inward_type_name,
              v.name AS vendor_name,
              d.name AS department_name,
              l.name AS location_name,
              p.employee_name AS received_by_name,
              sp.employee_name AS security_verified_by_name,
              ap.employee_name AS approved_by_name,
              ogp.pass_number AS reference_outward_pass_number,
              COALESCE(SUM(ii.quantity_received), 0) AS total_received,
              COALESCE(SUM(ii.quantity_accepted), 0) AS total_accepted,
              COALESCE(SUM(ii.quantity_rejected), 0) AS total_rejected
       FROM inward_gate_passes igp
       LEFT JOIN inward_types it ON it.id = igp.inward_type_id
       LEFT JOIN vendors v ON v.id = igp.vendor_id
       LEFT JOIN departments d ON d.id = igp.receiving_department_id
       LEFT JOIN locations l ON l.id = igp.receiving_location_id
       LEFT JOIN profiles p ON p.id = igp.received_by
       LEFT JOIN profiles sp ON sp.id = igp.security_verified_by
       LEFT JOIN profiles ap ON ap.id = igp.approved_by
       LEFT JOIN outward_gate_passes ogp ON ogp.id = igp.reference_outward_pass_id
       LEFT JOIN inward_gate_pass_items ii ON ii.inward_pass_id = igp.id
       GROUP BY igp.id
       ORDER BY igp.created_at DESC`
    )
    .all();

  res.json({ passes });
});

gatePassesRouter.get('/inward/:id', requirePermission('inward', 'view'), async (req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: igp } = await supa.from('inward_gate_passes').select('*').eq('id', req.params.id).maybeSingle();
    if (!igp) {
      res.status(404).json({ error: 'Inward gate pass not found.' });
      return;
    }

    const [itemsRes, inTypes, vendors, depts, locs, profiles, outPassRes, txnsRes] = await Promise.all([
      supa.from('inward_gate_pass_items').select('*').eq('inward_pass_id', req.params.id),
      supaCachedSelect<Record<string, unknown>>(supa, 'inward_types', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
      igp.reference_outward_pass_id
        ? supa.from('outward_gate_passes').select('id, pass_number, outward_date').eq('id', igp.reference_outward_pass_id).maybeSingle()
        : Promise.resolve({ data: null }),
      supa
        .from('approval_transactions')
        .select('*')
        .eq('module', 'inward_gate_passes')
        .eq('record_id', req.params.id)
        .order('step_sequence', { ascending: true }),
    ]);

    const itM = indexBy(inTypes);
    const vM = indexBy(vendors);
    const dM = indexBy(depts);
    const lM = indexBy(locs);
    const pM = indexBy(profiles);

    const pass = {
      ...igp,
      inward_type_name: itM.get(String(igp.inward_type_id))?.name ?? null,
      vendor_name: igp.vendor_id ? vM.get(String(igp.vendor_id))?.name ?? null : null,
      department_name: dM.get(String(igp.receiving_department_id))?.name ?? null,
      location_name: igp.receiving_location_id ? lM.get(String(igp.receiving_location_id))?.name ?? null : null,
      received_by_name: pM.get(String(igp.received_by))?.employee_name ?? null,
      security_verified_by_name: igp.security_verified_by
        ? pM.get(String(igp.security_verified_by))?.employee_name ?? null
        : null,
      approved_by_name: igp.approved_by ? pM.get(String(igp.approved_by))?.employee_name ?? null : null,
      reference_outward_pass_number: outPassRes.data?.pass_number ?? null,
      reference_outward_date: outPassRes.data?.outward_date ?? null,
    };

    const approvals = (txnsRes.data || []).map((at) => ({
      ...at,
      approver_name: at.approver_id ? pM.get(String(at.approver_id))?.employee_name ?? null : null,
    }));

    res.json({ pass, items: itemsRes.data || [], approvals });
    return;
  }

  const pass = db
    .prepare(
      `SELECT igp.*,
              it.name AS inward_type_name,
              v.name AS vendor_name,
              d.name AS department_name,
              l.name AS location_name,
              p.employee_name AS received_by_name,
              sp.employee_name AS security_verified_by_name,
              ap.employee_name AS approved_by_name,
              ogp.pass_number AS reference_outward_pass_number,
              ogp.outward_date AS reference_outward_date
       FROM inward_gate_passes igp
       LEFT JOIN inward_types it ON it.id = igp.inward_type_id
       LEFT JOIN vendors v ON v.id = igp.vendor_id
       LEFT JOIN departments d ON d.id = igp.receiving_department_id
       LEFT JOIN locations l ON l.id = igp.receiving_location_id
       LEFT JOIN profiles p ON p.id = igp.received_by
       LEFT JOIN profiles sp ON sp.id = igp.security_verified_by
       LEFT JOIN profiles ap ON ap.id = igp.approved_by
       LEFT JOIN outward_gate_passes ogp ON ogp.id = igp.reference_outward_pass_id
       WHERE igp.id = ?`
    )
    .get(req.params.id);

  if (!pass) {
    res.status(404).json({ error: 'Inward gate pass not found.' });
    return;
  }

  const items = db
    .prepare('SELECT * FROM inward_gate_pass_items WHERE inward_pass_id = ?')
    .all(req.params.id);

  const approvals = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       WHERE at.module = 'inward_gate_passes' AND at.record_id = ?
       ORDER BY at.step_sequence ASC`
    )
    .all(req.params.id);

  res.json({ pass, items, approvals });
});

const createInwardSchema = z.object({
  inward_date: z.string().optional(),
  inward_time: z.string().optional(),
  inward_type_id: z.string().min(1),
  vendor_id: z.string().optional().nullable(),
  contact_details: z.string().optional().nullable(),
  challan_number: z.string().optional().nullable(),
  invoice_number: z.string().optional().nullable(),
  reference_outward_pass_id: z.string().optional().nullable(),
  receiving_department_id: z.string().min(1),
  receiving_location_id: z.string().optional().nullable(),
  vehicle_number: z.string().optional().nullable(),
  driver_name: z.string().optional().nullable(),
  remarks: z.string().optional().nullable(),
  submit_for_approval: z.boolean().default(false),
  items: z
    .array(
      z.object({
        outward_item_id: z.string().optional().nullable(),
        asset_id: z.string().optional().nullable(),
        asset_name: z.string().min(1),
        serial_number: z.string().optional().nullable(),
        quantity_received: z.coerce.number().positive(),
        quantity_accepted: z.coerce.number().min(0),
        quantity_rejected: z.coerce.number().min(0).default(0),
        condition_on_return: z.string().optional().nullable(),
        remarks: z.string().optional().nullable(),
      })
    )
    .min(1),
});

gatePassesRouter.post('/inward', requirePermission('inward', 'create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createInwardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid inward gate pass.' });
    return;
  }
  const d = parsed.data;

  // Duplicate serial check & received >= accepted + rejected
  const seenSerials = new Set<string>();
  for (const item of d.items) {
    if (item.quantity_accepted + item.quantity_rejected > item.quantity_received) {
      res.status(400).json({
        error: `Accepted (${item.quantity_accepted}) + Rejected (${item.quantity_rejected}) cannot exceed Received (${item.quantity_received}) for '${item.asset_name}'.`,
      });
      return;
    }
    const trimmedSn = String(item.serial_number || '').trim();
    if (trimmedSn) {
      const snKey = trimmedSn.toLowerCase();
      if (seenSerials.has(snKey)) {
        res.status(400).json({
          error: `Duplicate Serial Number blocked: '${trimmedSn}' appears multiple times in the same inward receipt.`,
        });
        return;
      }
      seenSerials.add(snKey);
    }
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    try {
      type RefOut = {
        id: string;
        pass_number: string;
        approval_status: string;
        expected_return_date: string | null;
        requested_by: string;
        destination_name: string | null;
      };
      let refOut: RefOut | null = null;
      if (d.reference_outward_pass_id) {
        const { data } = await supa
          .from('outward_gate_passes')
          .select('id, pass_number, approval_status, expected_return_date, requested_by, destination_name')
          .eq('id', d.reference_outward_pass_id)
          .maybeSingle();
        if (!data) {
          res.status(400).json({ error: 'Referenced Outward Gate Pass not found.' });
          return;
        }
        if (data.approval_status !== 'Approved & Dispatched') {
          res.status(400).json({
            error: `Outward Gate Pass ${data.pass_number} has status '${data.approval_status}'. Only physically dispatched outward passes can be reconciled.`,
          });
          return;
        }
        refOut = data as RefOut;
      }

      // Pre-validate outward line balances & block Non-Returnable return attempts
      const outwardItemIds = Array.from(
        new Set(d.items.map((it) => it.outward_item_id).filter(Boolean).map(String))
      );
      const outItemMap = new Map<string, Record<string, unknown>>();
      if (outwardItemIds.length > 0) {
        const { data: fetchedOutItems } = await supa
          .from('outward_gate_pass_items')
          .select('id, outward_pass_id, asset_id, asset_name, quantity_outward, quantity_returned, movement_classification')
          .in('id', outwardItemIds);
        for (const oi of fetchedOutItems || []) {
          outItemMap.set(String(oi.id), oi as Record<string, unknown>);
        }
      }

      const resolvedItems: Array<typeof d.items[number] & { resolvedAssetId: string | null }> = [];
      for (const item of d.items) {
        let resolvedAssetId = item.asset_id || null;
        if (item.outward_item_id) {
          const outItem = outItemMap.get(String(item.outward_item_id));
          if (!outItem) {
            res.status(400).json({ error: `Referenced outward line item not found for '${item.asset_name}'.` });
            return;
          }
          if (String(outItem.movement_classification || 'returnable') === 'non_returnable') {
            res.status(400).json({
              error: `Non-returnable outward items cannot be processed through Return Reconciliation ('${outItem.asset_name}').`,
            });
            return;
          }
          const pendingBalance = Number(outItem.quantity_outward) - Number(outItem.quantity_returned);
          if (item.quantity_accepted > pendingBalance) {
            res.status(400).json({
              error: `Excess return blocked for '${outItem.asset_name}': Accepted quantity (${item.quantity_accepted}) exceeds pending return balance (${pendingBalance}).`,
            });
            return;
          }
          resolvedAssetId = resolvedAssetId || (outItem.asset_id as string | null);
        }
        resolvedItems.push({ ...item, resolvedAssetId });
      }

      const inwardId = crypto.randomUUID();
      const passNumber = await supaGenerateDocumentNumber(supa, 'INWARD');
      const inDate = d.inward_date || todayDateIst();
      const inTime = d.inward_time || currentTimeIst();
      const approvalStatus = d.submit_for_approval ? 'Pending Approval' : 'Verified & Accepted';

      const { error: inErr } = await supa.from('inward_gate_passes').insert({
        id: inwardId,
        pass_number: passNumber,
        inward_date: inDate,
        inward_time: inTime,
        inward_type_id: d.inward_type_id,
        vendor_id: d.vendor_id || null,
        contact_details: d.contact_details || null,
        challan_number: d.challan_number || null,
        invoice_number: d.invoice_number || null,
        reference_outward_pass_id: d.reference_outward_pass_id || null,
        receiving_department_id: d.receiving_department_id,
        receiving_location_id: d.receiving_location_id || null,
        received_by: req.user!.id,
        security_verified_by: d.submit_for_approval ? null : req.user!.id,
        security_verified_at: d.submit_for_approval ? null : nowIsoIst(),
        vehicle_number: d.vehicle_number || null,
        driver_name: d.driver_name || null,
        remarks: d.remarks || null,
        approval_status: approvalStatus,
      });
      if (inErr) {
        res.status(400).json({ error: inErr.message });
        return;
      }

      // Insert inward items (trigger reconciles only when approval_status IN ('Verified & Accepted', 'Approved'))
      const { error: itemErr } = await supa.from('inward_gate_pass_items').insert(
        resolvedItems.map((it) => ({
          id: crypto.randomUUID(),
          inward_pass_id: inwardId,
          outward_item_id: it.outward_item_id || null,
          asset_id: it.resolvedAssetId,
          asset_name: it.asset_name,
          serial_number: it.serial_number || null,
          quantity_received: it.quantity_received,
          quantity_accepted: it.quantity_accepted,
          quantity_rejected: it.quantity_rejected,
          condition_on_return: it.condition_on_return || 'Good',
          remarks: it.remarks || null,
        }))
      );
      if (itemErr) {
        await supa.from('inward_gate_passes').delete().eq('id', inwardId);
        res.status(400).json({ error: itemErr.message });
        return;
      }

      const [depts, vendors] = await Promise.all([
        supaCachedSelect<{ id: string; name: string }>(supa, 'departments', 'id, name', 60_000),
        supaCachedSelect<{ id: string; name: string }>(supa, 'vendors', 'id, name', 30_000),
      ]);
      const deptName = depts.find((dp) => dp.id === d.receiving_department_id)?.name || 'Department';
      const vendorName = d.vendor_id
        ? vendors.find((v) => v.id === d.vendor_id)?.name || refOut?.destination_name || 'Vendor'
        : refOut?.destination_name || 'Vendor / Internal';

      const emailItems: EmailEventItem[] = resolvedItems.map((it) => ({
        asset_name: it.asset_name,
        quantity: it.quantity_accepted > 0 ? it.quantity_accepted : it.quantity_received,
        classification: 'returnable',
        purpose: `Condition: ${it.condition_on_return || 'Good'} | Recv: ${it.quantity_received}, Acc: ${it.quantity_accepted}, Rej: ${it.quantity_rejected}`,
        destination: vendorName,
      }));

      if (d.submit_for_approval) {
        const [workflows, steps, roles] = await Promise.all([
          supaCachedSelect<Record<string, unknown>>(supa, 'approval_workflows', '*', 30_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'approval_steps', '*', 30_000, 'sequence_number', true),
          supaCachedSelect<Record<string, unknown>>(supa, 'roles', 'id, name', 60_000),
        ]);
        const roleM = indexBy(roles);
        const matchedWf = workflows
          .filter((w) => {
            if (w.movement_type !== 'Inward' || w.is_active === false) return false;
            if (w.department_id && String(w.department_id) !== d.receiving_department_id) return false;
            return true;
          })
          .sort((a, b) => (b.department_id ? 1 : 0) - (a.department_id ? 1 : 0))[0];

        const wfSteps = matchedWf
          ? steps
              .filter((s) => String(s.workflow_id) === String(matchedWf.id) && s.is_active !== false)
              .map((s) => ({
                sequence_number: Number(s.sequence_number),
                role_name: String(roleM.get(String(s.approver_role_id))?.name || ''),
              }))
              .filter((s) => Boolean(s.role_name))
          : [];

        const approvalSteps =
          wfSteps.length > 0
            ? wfSteps
            : [
                { sequence_number: 1, role_name: 'Security Gate Operator' },
                { sequence_number: 2, role_name: 'Department HOD' },
                { sequence_number: 3, role_name: 'Biomedical Department' },
              ];

        await Promise.all([
          supa.from('approval_transactions').insert(
            approvalSteps.map((st) => ({
              id: crypto.randomUUID(),
              module: 'inward_gate_passes',
              record_id: inwardId,
              step_sequence: st.sequence_number,
              approver_role_name: st.role_name,
              decision: 'Pending',
            }))
          ),
          supaCreateNotification(supa, {
            recipientRole: approvalSteps[0]?.role_name || 'Department HOD',
            type: 'Approval Alert',
            title: `Inward Verification Pending: ${passNumber}`,
            message: `${req.user!.employee_name} submitted Inward Pass ${passNumber} for verification and approval.`,
            module: 'approvals',
            recordId: inwardId,
          }),
          supaWriteAuditLog(supa, {
            userId: req.user!.id,
            username: req.user!.username,
            action: 'INWARD_SUBMITTED_FOR_APPROVAL',
            module: 'Inward Gate Pass',
            recordId: inwardId,
            newValue: {
              pass_number: passNumber,
              reference_outward_pass_id: d.reference_outward_pass_id || null,
              items: d.items.map((i) => ({ name: i.asset_name, received: i.quantity_received, accepted: i.quantity_accepted, rejected: i.quantity_rejected })),
            },
            ipAddress: req.ip,
          }),
        ]);

        await enqueueEmailEvent({
          eventKey: 'inward_created',
          eventTitle: 'Inward Gate Pass Submitted for Approval',
          relatedModule: 'inward_gate_passes',
          relatedId: inwardId,
          passNumber,
          departmentId: d.receiving_department_id,
          departmentName: deptName,
          requesterId: req.user!.id,
          vendorId: d.vendor_id || null,
          destinationName: vendorName,
          statusText: `Pending Approval (${approvalSteps[0]?.role_name || 'Department HOD'})`,
          summaryMessage: `Inward Gate Pass ${passNumber} was submitted by ${req.user!.employee_name} and awaits approval before return reconciliation completes.`,
          remarksText: d.remarks,
          stepRoleNames: [approvalSteps[0]?.role_name || 'Department HOD'],
          items: emailItems,
        });

        invalidateDashboardCache();
        res.status(201).json({ id: inwardId, pass_number: passNumber, approval_status: approvalStatus });
        return;
      }

      let returnSummaryMsg = `Inward Gate Pass ${passNumber} verified and accepted.`;
      if (d.reference_outward_pass_id && refOut) {
        const returnTxnId = crypto.randomUUID();
        await supa.from('asset_return_transactions').insert({
          id: returnTxnId,
          outward_pass_id: d.reference_outward_pass_id,
          inward_pass_id: inwardId,
          return_date: inDate,
          recorded_by: req.user!.id,
          remarks: d.remarks || null,
        });

        const returnItems = resolvedItems
          .filter((it) => it.outward_item_id)
          .map((it) => ({
            id: crypto.randomUUID(),
            return_transaction_id: returnTxnId,
            outward_item_id: it.outward_item_id!,
            quantity_returned: it.quantity_accepted,
            quantity_rejected: it.quantity_rejected,
            condition_status: it.condition_on_return || 'Good',
            serial_numbers_reconciled: it.serial_number || null,
          }));
        if (returnItems.length > 0) {
          await supa.from('asset_return_items').insert(returnItems);
        }

        const [outItemsRes, assetStatuses, repStatuses] = await Promise.all([
          supa
            .from('outward_gate_pass_items')
            .select('asset_id, quantity_outward, quantity_returned, movement_classification')
            .eq('outward_pass_id', d.reference_outward_pass_id),
          supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000),
          supaCachedSelect<{ id: string; code: string }>(supa, 'repair_statuses', 'id, code', 60_000),
        ]);
        const retOutItems = (outItemsRes.data || []).filter(
          (r) => String(r.movement_classification || 'returnable') !== 'non_returnable'
        );

        const totalOutward = retOutItems.reduce((s, r) => s + Number(r.quantity_outward || 0), 0);
        const totalReturned = retOutItems.reduce((s, r) => s + Number(r.quantity_returned || 0), 0);
        const pending = Math.max(0, totalOutward - totalReturned);
        returnSummaryMsg = `Inward ${passNumber} verified against ${refOut.pass_number}. Returnable Returned: ${totalReturned}/${totalOutward}. Pending: ${pending}.`;

        const postReturnTasks: Promise<unknown>[] = [
          supaCreateNotification(supa, {
            recipientUserId: refOut.requested_by,
            type: pending <= 0 ? 'Inward Receipt' : 'Partial Return Alert',
            title: `${pending <= 0 ? 'Full Return Reconciled' : 'Partial Return Logged'}: ${refOut.pass_number}`,
            message: `Inward ${passNumber} accepted. Returned: ${totalReturned}/${totalOutward}. Pending: ${pending}.`,
            module: 'returns',
            recordId: d.reference_outward_pass_id,
          }),
        ];

        if (pending <= 0 && retOutItems.length > 0) {
          const activeStatus = assetStatuses.find((s) => s.code === 'ACT');
          if (activeStatus) {
            const assetIdsToActivate = Array.from(
              new Set(retOutItems.map((oi) => oi.asset_id).filter(Boolean).map(String))
            );
            if (assetIdsToActivate.length > 0) {
              postReturnTasks.push(
                Promise.resolve(
                  supa
                    .from('assets')
                    .update({ status_id: activeStatus.id, updated_at: nowIsoIst() })
                    .in('id', assetIdsToActivate)
                )
              );
            }
          }
          const compStatus = repStatuses.find((s) => s.code === 'COMPLETED');
          if (compStatus) {
            postReturnTasks.push(
              Promise.resolve(
                supa
                  .from('repair_requests')
                  .update({
                    inward_pass_id: inwardId,
                    repair_status_id: compStatus.id,
                    completed_at: nowIsoIst(),
                    updated_at: nowIsoIst(),
                  })
                  .eq('outward_pass_id', d.reference_outward_pass_id)
              )
            );
          }
        }

        await Promise.all(postReturnTasks);
      }

      await supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: d.reference_outward_pass_id ? 'INWARD_PARTIAL_RETURN_RECONCILED' : 'INWARD_PASS_CREATED',
        module: 'Inward Gate Pass',
        recordId: inwardId,
        newValue: {
          pass_number: passNumber,
          reference_outward_pass_id: d.reference_outward_pass_id || null,
          items: d.items.map((i) => ({ name: i.asset_name, accepted: i.quantity_accepted, rejected: i.quantity_rejected })),
        },
        ipAddress: req.ip,
      });

      await enqueueEmailEvent({
        eventKey: 'inward_created',
        eventTitle: 'Inward Gate Pass Recorded',
        relatedModule: 'inward_gate_passes',
        relatedId: inwardId,
        passNumber,
        departmentId: d.receiving_department_id,
        departmentName: deptName,
        requesterId: req.user!.id,
        vendorId: d.vendor_id || null,
        destinationName: vendorName,
        statusText: 'Verified & Accepted',
        summaryMessage: returnSummaryMsg,
        remarksText: d.remarks,
        items: emailItems,
      });

      await enqueueEmailEvent({
        eventKey: 'inward_verified',
        eventTitle: 'Inward Verification & Return Reconciled',
        relatedModule: 'inward_gate_passes',
        relatedId: inwardId,
        passNumber,
        departmentId: d.receiving_department_id,
        departmentName: deptName,
        requesterId: req.user!.id,
        vendorId: d.vendor_id || null,
        destinationName: vendorName,
        statusText: 'Verified & Accepted',
        summaryMessage: returnSummaryMsg,
        remarksText: d.remarks,
        items: emailItems,
      });

      invalidateDashboardCache();
      res.status(201).json({ id: inwardId, pass_number: passNumber, approval_status: approvalStatus });
      return;
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Inward receipt failed.' });
      return;
    }
  }

  const inwardId = crypto.randomUUID();
  const passNumber = generateDocumentNumber('INWARD');
  const inDate = d.inward_date || todayDateIst();
  const inTime = d.inward_time || currentTimeIst();
  const approvalStatus = d.submit_for_approval ? 'Pending Approval' : 'Verified & Accepted';
  const deptRow = db.prepare('SELECT name FROM departments WHERE id = ?').get(d.receiving_department_id) as
    | { name: string }
    | undefined;
  const vendorRow = d.vendor_id
    ? (db.prepare('SELECT name FROM vendors WHERE id = ?').get(d.vendor_id) as { name: string } | undefined)
    : undefined;
  let refPassNumber: string | null = null;
  let refDestName: string | null = null;
  let firstStepRole = 'Department HOD';
  let returnSummaryMsg = `Inward Gate Pass ${passNumber} verified and accepted.`;

  db.exec('BEGIN IMMEDIATE');
  try {
    if (d.reference_outward_pass_id) {
      const refOut = db
        .prepare('SELECT id, pass_number, approval_status, destination_name FROM outward_gate_passes WHERE id = ?')
        .get(d.reference_outward_pass_id) as
        | { id: string; pass_number: string; approval_status: string; destination_name: string | null }
        | undefined;
      if (!refOut) {
        throw new Error('Referenced Outward Gate Pass not found.');
      }
      if (refOut.approval_status !== 'Approved & Dispatched') {
        throw new Error(
          `Outward Gate Pass ${refOut.pass_number} has status '${refOut.approval_status}'. Only physically dispatched outward passes can be reconciled.`
        );
      }
      refPassNumber = refOut.pass_number;
      refDestName = refOut.destination_name;
    }

    db.prepare(
      `INSERT INTO inward_gate_passes (
        id, pass_number, inward_date, inward_time, inward_type_id, vendor_id,
        contact_details, challan_number, invoice_number, reference_outward_pass_id,
        receiving_department_id, receiving_location_id, received_by,
        security_verified_by, security_verified_at, vehicle_number, driver_name, remarks, approval_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      inwardId,
      passNumber,
      inDate,
      inTime,
      d.inward_type_id,
      d.vendor_id || null,
      d.contact_details || null,
      d.challan_number || null,
      d.invoice_number || null,
      d.reference_outward_pass_id || null,
      d.receiving_department_id,
      d.receiving_location_id || null,
      req.user!.id,
      d.submit_for_approval ? null : req.user!.id,
      d.submit_for_approval ? null : nowIsoIst(),
      d.vehicle_number || null,
      d.driver_name || null,
      d.remarks || null,
      approvalStatus
    );

    const itemIns = db.prepare(
      `INSERT INTO inward_gate_pass_items (
        id, inward_pass_id, outward_item_id, asset_id, asset_name, serial_number,
        quantity_received, quantity_accepted, quantity_rejected, condition_on_return, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let returnTxnId: string | null = null;
    if (d.reference_outward_pass_id && !d.submit_for_approval) {
      returnTxnId = crypto.randomUUID();
      db.prepare(
        'INSERT INTO asset_return_transactions (id, outward_pass_id, inward_pass_id, return_date, recorded_by, remarks) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(returnTxnId, d.reference_outward_pass_id, inwardId, inDate, req.user!.id, d.remarks || null);
    }

    for (const item of d.items) {
      let resolvedAssetId = item.asset_id || null;

      if (item.outward_item_id) {
        const outItem = db
          .prepare(
            "SELECT id, outward_pass_id, asset_id, asset_name, quantity_outward, quantity_returned, COALESCE(movement_classification, 'returnable') AS movement_classification FROM outward_gate_pass_items WHERE id = ?"
          )
          .get(item.outward_item_id) as
          | {
              id: string;
              outward_pass_id: string;
              asset_id: string | null;
              asset_name: string;
              quantity_outward: number;
              quantity_returned: number;
              movement_classification: string;
            }
          | undefined;

        if (!outItem) {
          throw new Error(`Referenced outward line item not found for '${item.asset_name}'.`);
        }

        if (outItem.movement_classification === 'non_returnable') {
          throw new Error(
            `Non-returnable outward items cannot be processed through Return Reconciliation ('${outItem.asset_name}').`
          );
        }

        const pendingBalance = outItem.quantity_outward - outItem.quantity_returned;
        if (item.quantity_accepted > pendingBalance) {
          throw new Error(
            `Excess return blocked for '${outItem.asset_name}': Accepted quantity (${item.quantity_accepted}) exceeds pending return balance (${pendingBalance}).`
          );
        }

        resolvedAssetId = resolvedAssetId || outItem.asset_id;
        if (!d.submit_for_approval) {
          db.prepare('UPDATE outward_gate_pass_items SET quantity_returned = quantity_returned + ? WHERE id = ?').run(
            item.quantity_accepted,
            outItem.id
          );

          if (returnTxnId) {
            db.prepare(
              `INSERT INTO asset_return_items (id, return_transaction_id, outward_item_id, quantity_returned, quantity_rejected, condition_status, serial_numbers_reconciled)
               VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).run(
              crypto.randomUUID(),
              returnTxnId,
              outItem.id,
              item.quantity_accepted,
              item.quantity_rejected,
              item.condition_on_return || 'Good',
              item.serial_number || null
            );
          }
        }
      }

      itemIns.run(
        crypto.randomUUID(),
        inwardId,
        item.outward_item_id || null,
        resolvedAssetId,
        item.asset_name,
        item.serial_number || null,
        item.quantity_received,
        item.quantity_accepted,
        item.quantity_rejected,
        item.condition_on_return || 'Good',
        item.remarks || null
      );
    }

    if (d.submit_for_approval) {
      const allInWfs = db
        .prepare("SELECT * FROM approval_workflows WHERE movement_type = 'Inward' AND is_active = 1")
        .all() as Array<Record<string, unknown>>;
      const matchedWf = allInWfs
        .filter((w) => !w.department_id || String(w.department_id) === d.receiving_department_id)
        .sort((a, b) => (b.department_id ? 1 : 0) - (a.department_id ? 1 : 0))[0];

      const wfSteps = matchedWf
        ? (db
            .prepare(
              `SELECT s.sequence_number, r.name AS role_name
               FROM approval_steps s
               JOIN roles r ON r.id = s.approver_role_id
               WHERE s.workflow_id = ? AND s.is_active = 1
               ORDER BY s.sequence_number ASC`
            )
            .all(String(matchedWf.id)) as Array<{ sequence_number: number; role_name: string }>)
        : [];

      const approvalSteps =
        wfSteps.length > 0
          ? wfSteps
          : [
              { sequence_number: 1, role_name: 'Security Gate Operator' },
              { sequence_number: 2, role_name: 'Department HOD' },
              { sequence_number: 3, role_name: 'Biomedical Department' },
            ];
      firstStepRole = approvalSteps[0]?.role_name || 'Department HOD';

      const appStmt = db.prepare(
        `INSERT INTO approval_transactions (id, module, record_id, step_sequence, approver_role_name, decision)
         VALUES (?, 'inward_gate_passes', ?, ?, ?, 'Pending')`
      );
      for (const st of approvalSteps) {
        appStmt.run(crypto.randomUUID(), inwardId, st.sequence_number, st.role_name);
      }

      createNotification({
        recipientRole: firstStepRole,
        type: 'Approval Alert',
        title: `Inward Verification Pending: ${passNumber}`,
        message: `${req.user!.employee_name} submitted Inward Pass ${passNumber} for verification and approval.`,
        module: 'approvals',
        recordId: inwardId,
      });
    } else if (d.reference_outward_pass_id) {
      const totals = db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' THEN quantity_outward ELSE 0 END), 0) AS total_outward,
                  COALESCE(SUM(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' THEN quantity_returned ELSE 0 END), 0) AS total_returned,
                  MIN(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' AND (quantity_outward - quantity_returned) > 0 THEN expected_return_date ELSE NULL END) AS earliest_item_expected
           FROM outward_gate_pass_items WHERE outward_pass_id = ?`
        )
        .get(d.reference_outward_pass_id) as {
        total_outward: number;
        total_returned: number;
        earliest_item_expected: string | null;
      };

      const outPass = db
        .prepare('SELECT pass_number, expected_return_date, requested_by FROM outward_gate_passes WHERE id = ?')
        .get(d.reference_outward_pass_id) as {
        pass_number: string;
        expected_return_date: string | null;
        requested_by: string;
      };

      const pending = Math.max(0, totals.total_outward - totals.total_returned);
      const effectiveExp = totals.earliest_item_expected || outPass.expected_return_date;
      const today = todayDateIst();
      let newReturnStatus = 'Partially Returned';
      if (totals.total_outward <= 0) {
        newReturnStatus = 'Non-Returnable';
      } else if (pending <= 0) {
        newReturnStatus = 'Fully Returned';
      } else if (effectiveExp && effectiveExp < today) {
        newReturnStatus = 'Overdue';
      }
      returnSummaryMsg = `Inward ${passNumber} verified against ${outPass.pass_number}. Returnable Returned: ${totals.total_returned}/${totals.total_outward}. Pending: ${pending}.`;

      db.prepare('UPDATE outward_gate_passes SET return_status = ?, updated_at = ? WHERE id = ?').run(
        newReturnStatus,
        nowIsoIst(),
        d.reference_outward_pass_id
      );

      if (newReturnStatus === 'Fully Returned') {
        const activeStatus = db.prepare("SELECT id FROM asset_statuses WHERE code='ACT'").get() as
          | { id: string }
          | undefined;
        if (activeStatus) {
          const outItems = db
            .prepare(
              "SELECT asset_id FROM outward_gate_pass_items WHERE outward_pass_id = ? AND asset_id IS NOT NULL AND COALESCE(movement_classification, 'returnable') = 'returnable'"
            )
            .all(d.reference_outward_pass_id) as Array<{ asset_id: string }>;
          for (const oi of outItems) {
            db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?').run(
              activeStatus.id,
              nowIsoIst(),
              oi.asset_id
            );
          }
        }
        const compStatus = db.prepare("SELECT id FROM repair_statuses WHERE code='COMPLETED'").get() as
          | { id: string }
          | undefined;
        if (compStatus) {
          db.prepare(
            'UPDATE repair_requests SET inward_pass_id = ?, repair_status_id = ?, completed_at = ?, updated_at = ? WHERE outward_pass_id = ?'
          ).run(inwardId, compStatus.id, nowIsoIst(), nowIsoIst(), d.reference_outward_pass_id);
        }
      }

      createNotification({
        recipientUserId: outPass.requested_by,
        type: pending <= 0 ? 'Inward Receipt' : 'Partial Return Alert',
        title: `${pending <= 0 ? 'Full Return Reconciled' : 'Partial Return Logged'}: ${outPass.pass_number}`,
        message: `Inward ${passNumber} accepted. Returned: ${totals.total_returned}/${totals.total_outward}. Pending: ${pending}.`,
        module: 'returns',
        recordId: d.reference_outward_pass_id,
      });
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: d.submit_for_approval
        ? 'INWARD_SUBMITTED_FOR_APPROVAL'
        : d.reference_outward_pass_id
          ? 'INWARD_PARTIAL_RETURN_RECONCILED'
          : 'INWARD_PASS_CREATED',
      module: 'Inward Gate Pass',
      recordId: inwardId,
      newValue: {
        pass_number: passNumber,
        reference_outward_pass_id: d.reference_outward_pass_id || null,
        items: d.items.map((i) => ({ name: i.asset_name, accepted: i.quantity_accepted, rejected: i.quantity_rejected })),
      },
      ipAddress: req.ip,
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err instanceof Error ? err.message : 'Inward receipt failed.' });
    return;
  }

  const vendorName = vendorRow?.name || refDestName || 'Vendor / Internal';
  const emailItems: EmailEventItem[] = d.items.map((it) => ({
    asset_name: it.asset_name,
    quantity: it.quantity_accepted > 0 ? it.quantity_accepted : it.quantity_received,
    classification: 'returnable',
    purpose: `Condition: ${it.condition_on_return || 'Good'} | Recv: ${it.quantity_received}, Acc: ${it.quantity_accepted}, Rej: ${it.quantity_rejected}`,
    destination: vendorName,
  }));

  if (d.submit_for_approval) {
    await enqueueEmailEvent({
      eventKey: 'inward_created',
      eventTitle: 'Inward Gate Pass Submitted for Approval',
      relatedModule: 'inward_gate_passes',
      relatedId: inwardId,
      passNumber,
      departmentId: d.receiving_department_id,
      departmentName: deptRow?.name || 'Department',
      requesterId: req.user!.id,
      vendorId: d.vendor_id || null,
      destinationName: vendorName,
      statusText: `Pending Approval (${firstStepRole})`,
      summaryMessage: `Inward Gate Pass ${passNumber} (${refPassNumber ? `against ${refPassNumber}` : 'Direct Receipt'}) was submitted by ${req.user!.employee_name} for approval.`,
      remarksText: d.remarks,
      stepRoleNames: [firstStepRole],
      items: emailItems,
    });
  } else {
    await enqueueEmailEvent({
      eventKey: 'inward_created',
      eventTitle: 'Inward Gate Pass Recorded',
      relatedModule: 'inward_gate_passes',
      relatedId: inwardId,
      passNumber,
      departmentId: d.receiving_department_id,
      departmentName: deptRow?.name || 'Department',
      requesterId: req.user!.id,
      vendorId: d.vendor_id || null,
      destinationName: vendorName,
      statusText: 'Verified & Accepted',
      summaryMessage: returnSummaryMsg,
      remarksText: d.remarks,
      items: emailItems,
    });
    await enqueueEmailEvent({
      eventKey: 'inward_verified',
      eventTitle: 'Inward Verification & Return Reconciled',
      relatedModule: 'inward_gate_passes',
      relatedId: inwardId,
      passNumber,
      departmentId: d.receiving_department_id,
      departmentName: deptRow?.name || 'Department',
      requesterId: req.user!.id,
      vendorId: d.vendor_id || null,
      destinationName: vendorName,
      statusText: 'Verified & Accepted',
      summaryMessage: returnSummaryMsg,
      remarksText: d.remarks,
      items: emailItems,
    });
  }

  res.status(201).json({ id: inwardId, pass_number: passNumber, approval_status: approvalStatus });
});

// ============================================================================
// PARTIAL RETURN TRACKER (§9) — STRICTLY RETURNABLE ITEMS ONLY
// ============================================================================
gatePassesRouter.get('/returns/tracker', requirePermission('returns', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: passesRows }, { data: itemsRows }, depts, vendors, profiles] = await Promise.all([
      supa
        .from('outward_gate_passes')
        .select(
          'id, pass_number, outward_date, expected_return_date, approval_status, return_status, requesting_department_id, vendor_id, destination_name, requested_by'
        )
        .order('outward_date', { ascending: false }),
      supa
        .from('outward_gate_pass_items')
        .select('outward_pass_id, asset_name, quantity_outward, quantity_returned, movement_classification, expected_return_date'),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
    ]);
    const passes = (passesRows || []) as Array<Record<string, unknown>>;
    const items = (itemsRows || []) as Array<Record<string, unknown>>;

    const dM = indexBy(depts);
    const vM = indexBy(vendors);
    const pM = indexBy(profiles);
    const today = todayDateIst();

    const tracker = passes
      .map((ogp) => {
        // Strictly include only Returnable line items; exclude pure Non-Returnable gate passes
        const pItems = items.filter(
          (oi) =>
            String(oi.outward_pass_id) === String(ogp.id) &&
            String(oi.movement_classification || 'returnable') !== 'non_returnable'
        );
        if (pItems.length === 0) return null;

        const totalOutward = pItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
        const totalReturned = pItems.reduce((s, i) => s + Number(i.quantity_returned || 0), 0);
        const pendingReturn = Math.max(0, totalOutward - totalReturned);
        const earliestPendingExp =
          pItems
            .filter((i) => Number(i.quantity_outward || 0) - Number(i.quantity_returned || 0) > 0)
            .map((i) => (i.expected_return_date ? String(i.expected_return_date) : ogp.expected_return_date ? String(ogp.expected_return_date) : ''))
            .filter(Boolean)
            .sort()[0] || null;
        const expected = earliestPendingExp || (ogp.expected_return_date ? String(ogp.expected_return_date) : null);
        const appStatus = String(ogp.approval_status);

        let statusColor: 'green' | 'yellow' | 'red' | 'blue' = 'blue';
        let statusLabel = 'Approval Pending';

        if (appStatus !== 'Approved & Dispatched') {
          statusColor = 'blue';
          statusLabel = appStatus === 'Rejected' ? 'Rejected' : appStatus === 'Sent Back' ? 'Sent Back' : 'Approval Pending';
        } else if (pendingReturn <= 0) {
          statusColor = 'green';
          statusLabel = 'Fully Returned';
        } else if (expected && expected < today) {
          statusColor = 'red';
          statusLabel = 'Overdue';
        } else if (totalReturned > 0) {
          statusColor = 'yellow';
          statusLabel = 'Partially Returned';
        } else {
          statusColor = 'yellow';
          statusLabel = 'Pending Return';
        }

        const daysOutstanding =
          appStatus === 'Approved & Dispatched' && pendingReturn > 0
            ? computeDaysOutstanding(String(ogp.outward_date), expected, pendingReturn)
            : 0;

        return {
          outward_pass_id: ogp.id,
          outward_pass_number: ogp.pass_number,
          outward_date: ogp.outward_date,
          expected_return_date: expected,
          approval_status: ogp.approval_status,
          return_status: ogp.return_status,
          department_name: dM.get(String(ogp.requesting_department_id))?.name ?? null,
          vendor_name: ogp.vendor_id
            ? vM.get(String(ogp.vendor_id))?.name ?? ogp.destination_name
            : ogp.destination_name,
          responsible_person: pM.get(String(ogp.requested_by))?.employee_name ?? null,
          asset_names: pItems.map((i) => String(i.asset_name)).join(', '),
          total_outward: totalOutward,
          total_returned: totalReturned,
          pending_return: pendingReturn,
          days_outstanding: daysOutstanding,
          status_color: statusColor,
          status_label: statusLabel,
        };
      })
      .filter(Boolean);

    res.json({ tracker });
    return;
  }

  const rows = db
    .prepare(
      `SELECT ogp.id AS outward_pass_id,
              ogp.pass_number AS outward_pass_number,
              ogp.outward_date,
              COALESCE(
                MIN(CASE WHEN (oi.quantity_outward - oi.quantity_returned) > 0 THEN oi.expected_return_date ELSE NULL END),
                ogp.expected_return_date
              ) AS expected_return_date,
              ogp.approval_status,
              ogp.return_status,
              d.name AS department_name,
              COALESCE(v.name, ogp.destination_name) AS vendor_name,
              p.employee_name AS responsible_person,
              GROUP_CONCAT(oi.asset_name, ', ') AS asset_names,
              COALESCE(SUM(oi.quantity_outward), 0) AS total_outward,
              COALESCE(SUM(oi.quantity_returned), 0) AS total_returned,
              COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) AS pending_return
       FROM outward_gate_passes ogp
       JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id AND COALESCE(oi.movement_classification, 'returnable') = 'returnable'
       LEFT JOIN departments d ON d.id = ogp.requesting_department_id
       LEFT JOIN vendors v ON v.id = ogp.vendor_id
       LEFT JOIN profiles p ON p.id = ogp.requested_by
       GROUP BY ogp.id
       ORDER BY ogp.outward_date DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const today = todayDateIst();
  const tracker = rows.map((r) => {
    const totalOutward = Number(r.total_outward || 0);
    const totalReturned = Number(r.total_returned || 0);
    const pendingReturn = Math.max(0, Number(r.pending_return || 0));
    const expected = r.expected_return_date ? String(r.expected_return_date) : null;
    const appStatus = String(r.approval_status);

    let statusColor: 'green' | 'yellow' | 'red' | 'blue' = 'blue';
    let statusLabel = 'Approval Pending';

    if (appStatus !== 'Approved & Dispatched') {
      statusColor = 'blue';
      statusLabel = appStatus === 'Rejected' ? 'Rejected' : appStatus === 'Sent Back' ? 'Sent Back' : 'Approval Pending';
    } else if (pendingReturn <= 0) {
      statusColor = 'green';
      statusLabel = 'Fully Returned';
    } else if (expected && expected < today) {
      statusColor = 'red';
      statusLabel = 'Overdue';
    } else if (totalReturned > 0) {
      statusColor = 'yellow';
      statusLabel = 'Partially Returned';
    } else {
      statusColor = 'yellow';
      statusLabel = 'Pending Return';
    }

    const daysOutstanding =
      appStatus === 'Approved & Dispatched' && pendingReturn > 0
        ? computeDaysOutstanding(String(r.outward_date), expected, pendingReturn)
        : 0;

    return {
      ...r,
      total_outward: totalOutward,
      total_returned: totalReturned,
      pending_return: pendingReturn,
      days_outstanding: daysOutstanding,
      status_color: statusColor,
      status_label: statusLabel,
    };
  });

  res.json({ tracker });
});
