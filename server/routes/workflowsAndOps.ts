import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { type AuthenticatedRequest, requireAuth, requirePermission } from '../auth.ts';
import {
  createNotification,
  db,
  generateDocumentNumber,
  nowIsoIst,
  type SqlVal,
  todayDateIst,
  toSqlVal,
  writeAuditLog,
} from '../db.ts';
import {
  getCachedDashboardSummary,
  indexBy,
  invalidateDashboardCache,
  invalidateFinancialYearCache,
  invalidateSupaLookupCache,
  postgrestQuote,
  setCachedDashboardSummary,
  supaCachedSelect,
  supaCreateNotification,
  supaGenerateDocumentNumber,
  supaSelectAll,
  supaWriteAuditLog,
} from '../supaStore.ts';
import { getSupabaseAdmin } from '../supabaseAdmin.ts';
import { enqueueEmailEvent, type EmailEventItem } from '../emailService.ts';

export const opsRouter = Router();
opsRouter.use(requireAuth);

// ============================================================================
// APPROVAL WORKFLOWS & MULTI-LEVEL APPROVALS (§10)
// ============================================================================
opsRouter.get('/workflows', requirePermission('masters', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [workflows, steps, depts, cats, roles] = await Promise.all([
      supaCachedSelect<Record<string, unknown>>(supa, 'approval_workflows', '*', 30_000, 'created_at', false),
      supaCachedSelect<Record<string, unknown>>(supa, 'approval_steps', '*', 30_000, 'sequence_number', true),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'roles', 'id, name', 60_000),
    ]);
    const dM = indexBy(depts);
    const cM = indexBy(cats);
    const rM = indexBy(roles);

    const enrichedSteps: Array<Record<string, unknown>> = steps.map((s) => ({
      ...s,
      approver_role_name: rM.get(String(s.approver_role_id))?.name ?? null,
      approver_department_name: s.approver_department_id
        ? dM.get(String(s.approver_department_id))?.name ?? null
        : null,
    }));

    const enriched = workflows.map((wf) => ({
      ...wf,
      department_name: wf.department_id ? dM.get(String(wf.department_id))?.name ?? null : null,
      category_name: wf.asset_category_id ? cM.get(String(wf.asset_category_id))?.name ?? null : null,
      steps: enrichedSteps.filter((s) => String(s.workflow_id) === String(wf.id)),
    }));
    res.json({ workflows: enriched });
    return;
  }

  const workflows = db
    .prepare(
      `SELECT w.*, d.name AS department_name, ac.name AS category_name
       FROM approval_workflows w
       LEFT JOIN departments d ON d.id = w.department_id
       LEFT JOIN asset_categories ac ON ac.id = w.asset_category_id
       ORDER BY w.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const steps = db
    .prepare(
      `SELECT s.*, r.name AS approver_role_name, d.name AS approver_department_name
       FROM approval_steps s
       JOIN roles r ON r.id = s.approver_role_id
       LEFT JOIN departments d ON d.id = s.approver_department_id
       ORDER BY s.sequence_number ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const enriched = workflows.map((wf) => ({
    ...wf,
    steps: steps.filter((s) => s.workflow_id === wf.id),
  }));
  res.json({ workflows: enriched });
});

opsRouter.post('/workflows', requirePermission('masters', 'configure'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    workflow_name: z.string().min(2),
    movement_type: z.enum(['Outward', 'Inward', 'Transfer', 'Repair']),
    department_id: z.string().optional().nullable(),
    asset_category_id: z.string().optional().nullable(),
    steps: z
      .array(
        z.object({
          approver_role_id: z.string().min(1),
          approver_department_id: z.string().optional().nullable(),
          sequence_number: z.number().int().min(1),
          is_mandatory: z.boolean().default(true),
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid workflow configuration.' });
    return;
  }
  const d = parsed.data;
  const wfId = crypto.randomUUID();

  const supa = getSupabaseAdmin();
  if (supa) {
    const { error: wfErr } = await supa.from('approval_workflows').insert({
      id: wfId,
      workflow_name: d.workflow_name,
      department_id: d.department_id || null,
      asset_category_id: d.asset_category_id || null,
      movement_type: d.movement_type,
      is_active: true,
    });
    if (wfErr) {
      res.status(500).json({ error: wfErr.message });
      return;
    }

    const { error: stErr } = await supa.from('approval_steps').insert(
      d.steps.map((s) => ({
        id: crypto.randomUUID(),
        workflow_id: wfId,
        approval_level: s.sequence_number,
        approver_role_id: s.approver_role_id,
        approver_department_id: s.approver_department_id || null,
        sequence_number: s.sequence_number,
        is_mandatory: s.is_mandatory,
        is_active: true,
      }))
    );
    if (stErr) {
      res.status(500).json({ error: stErr.message });
      return;
    }

    invalidateSupaLookupCache('approval_workflows');
    invalidateSupaLookupCache('approval_steps');
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'APPROVAL_WORKFLOW_CREATED',
      module: 'Approval Workflows',
      recordId: wfId,
      newValue: d,
      ipAddress: req.ip,
    });
    res.status(201).json({ id: wfId });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare(
      'INSERT INTO approval_workflows (id, workflow_name, department_id, asset_category_id, movement_type) VALUES (?, ?, ?, ?, ?)'
    ).run(wfId, d.workflow_name, d.department_id || null, d.asset_category_id || null, d.movement_type);

    const insStep = db.prepare(
      `INSERT INTO approval_steps (id, workflow_id, approval_level, approver_role_id, approver_department_id, sequence_number, is_mandatory)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of d.steps) {
      insStep.run(
        crypto.randomUUID(),
        wfId,
        s.sequence_number,
        s.approver_role_id,
        s.approver_department_id || null,
        s.sequence_number,
        s.is_mandatory ? 1 : 0
      );
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'APPROVAL_WORKFLOW_CREATED',
      module: 'Approval Workflows',
      recordId: wfId,
      newValue: d,
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create workflow.' });
    return;
  }
  res.status(201).json({ id: wfId });
});

const workflowStepInputSchema = z.object({
  approver_role_id: z.string().min(1),
  approver_department_id: z.string().optional().nullable(),
  sequence_number: z.number().int().min(1),
  is_mandatory: z.boolean().default(true),
});

opsRouter.put('/workflows/:id', requirePermission('masters', 'configure'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const schema = z.object({
    workflow_name: z.string().min(2),
    movement_type: z.enum(['Outward', 'Inward', 'Transfer', 'Repair']),
    department_id: z.string().optional().nullable(),
    asset_category_id: z.string().optional().nullable(),
    is_active: z.boolean().optional(),
    steps: z.array(workflowStepInputSchema).min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workflow configuration.' });
    return;
  }
  const d = parsed.data;
  const normalizedSteps = d.steps.map((s, idx) => ({
    ...s,
    sequence_number: idx + 1,
  }));

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: existing } = await supa.from('approval_workflows').select('*').eq('id', id).maybeSingle();
    if (!existing) {
      res.status(404).json({ error: 'Approval workflow not found.' });
      return;
    }

    const patch: Record<string, unknown> = {
      workflow_name: d.workflow_name,
      movement_type: d.movement_type,
      department_id: d.department_id || null,
      asset_category_id: d.asset_category_id || null,
    };
    if (d.is_active !== undefined) patch.is_active = d.is_active;

    const { error: wfErr } = await supa.from('approval_workflows').update(patch).eq('id', id);
    if (wfErr) {
      res.status(500).json({ error: wfErr.message });
      return;
    }

    const { error: delErr } = await supa.from('approval_steps').delete().eq('workflow_id', id);
    if (delErr) {
      res.status(500).json({ error: delErr.message });
      return;
    }

    const { error: stErr } = await supa.from('approval_steps').insert(
      normalizedSteps.map((s) => ({
        id: crypto.randomUUID(),
        workflow_id: id,
        approval_level: s.sequence_number,
        approver_role_id: s.approver_role_id,
        approver_department_id: s.approver_department_id || null,
        sequence_number: s.sequence_number,
        is_mandatory: s.is_mandatory,
        is_active: true,
      }))
    );
    if (stErr) {
      res.status(500).json({ error: stErr.message });
      return;
    }

    invalidateSupaLookupCache('approval_workflows');
    invalidateSupaLookupCache('approval_steps');
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'APPROVAL_WORKFLOW_UPDATED',
      module: 'Approval Workflows',
      recordId: id,
      previousValue: existing,
      newValue: { ...d, steps: normalizedSteps },
      ipAddress: req.ip,
    });
    res.json({ id, message: 'Approval workflow updated.' });
    return;
  }

  const existing = db.prepare('SELECT * FROM approval_workflows WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Approval workflow not found.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE approval_workflows
       SET workflow_name = ?, department_id = ?, asset_category_id = ?, movement_type = ?,
           is_active = COALESCE(?, is_active)
       WHERE id = ?`
    ).run(
      d.workflow_name,
      d.department_id || null,
      d.asset_category_id || null,
      d.movement_type,
      d.is_active !== undefined ? (d.is_active ? 1 : 0) : null,
      id
    );

    db.prepare('DELETE FROM approval_steps WHERE workflow_id = ?').run(id);
    const insStep = db.prepare(
      `INSERT INTO approval_steps (id, workflow_id, approval_level, approver_role_id, approver_department_id, sequence_number, is_mandatory)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const s of normalizedSteps) {
      insStep.run(
        crypto.randomUUID(),
        id,
        s.sequence_number,
        s.approver_role_id,
        s.approver_department_id || null,
        s.sequence_number,
        s.is_mandatory ? 1 : 0
      );
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'APPROVAL_WORKFLOW_UPDATED',
      module: 'Approval Workflows',
      recordId: id,
      previousValue: existing,
      newValue: { ...d, steps: normalizedSteps },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update workflow.' });
    return;
  }
  res.json({ id, message: 'Approval workflow updated.' });
});

opsRouter.patch('/workflows/:id/status', requirePermission('masters', 'configure'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const parsed = z.object({ is_active: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'is_active boolean is required.' });
    return;
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: existing } = await supa.from('approval_workflows').select('id, workflow_name, is_active').eq('id', id).maybeSingle();
    if (!existing) {
      res.status(404).json({ error: 'Approval workflow not found.' });
      return;
    }
    const { error } = await supa
      .from('approval_workflows')
      .update({ is_active: parsed.data.is_active })
      .eq('id', id);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    invalidateSupaLookupCache('approval_workflows');
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: parsed.data.is_active ? 'APPROVAL_WORKFLOW_ACTIVATED' : 'APPROVAL_WORKFLOW_DEACTIVATED',
      module: 'Approval Workflows',
      recordId: id,
      previousValue: existing,
      newValue: { is_active: parsed.data.is_active },
      ipAddress: req.ip,
    });
    res.json({ id, is_active: parsed.data.is_active });
    return;
  }

  const existing = db.prepare('SELECT id, workflow_name, is_active FROM approval_workflows WHERE id = ?').get(id);
  if (!existing) {
    res.status(404).json({ error: 'Approval workflow not found.' });
    return;
  }
  db.prepare('UPDATE approval_workflows SET is_active = ? WHERE id = ?').run(
    parsed.data.is_active ? 1 : 0,
    id
  );
  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: parsed.data.is_active ? 'APPROVAL_WORKFLOW_ACTIVATED' : 'APPROVAL_WORKFLOW_DEACTIVATED',
    module: 'Approval Workflows',
    recordId: id,
    previousValue: existing,
    newValue: { is_active: parsed.data.is_active },
    ipAddress: req.ip,
  });
  res.json({ id, is_active: parsed.data.is_active });
});

function nrAssetStatusCode(purpose?: string | null): string {
  const p = String(purpose || '').toLowerCase();
  if (p.includes('donat')) return 'DONATED';
  if (p.includes('sale') || p.includes('sold')) return 'SOLD';
  if (p.includes('scrap')) return 'SCR';
  if (p.includes('write')) return 'WRITEOFF';
  return 'PERM_DISP';
}

opsRouter.get('/approvals/queue', requirePermission('approvals', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [
      { data: queuePassesRows },
      { data: inwardQueueRows },
      { data: historyTxnsRows },
      depts,
      profiles,
      purposes,
      vendors,
      inTypes,
    ] = await Promise.all([
      supa
        .from('outward_gate_passes')
        .select('*')
        .in('approval_status', ['Pending Approval', 'In Review'])
        .order('created_at', { ascending: false }),
      supa
        .from('inward_gate_passes')
        .select('*')
        .in('approval_status', ['Pending Approval', 'In Review'])
        .order('created_at', { ascending: false }),
      supa
        .from('approval_transactions')
        .select('*')
        .neq('decision', 'Pending')
        .order('decided_at', { ascending: false })
        .limit(100),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'outward_purposes', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'inward_types', 'id, name', 60_000),
    ]);

    const queuePasses = (queuePassesRows || []) as Array<Record<string, unknown>>;
    const inwardQueuePasses = (inwardQueueRows || []) as Array<Record<string, unknown>>;
    const historyTxns = (historyTxnsRows || []) as Array<Record<string, unknown>>;

    const queueIds = queuePasses.map((o) => String(o.id));
    const inwardIds = inwardQueuePasses.map((i) => String(i.id));
    const refOutIdsForInward = [...new Set(inwardQueuePasses.map((i) => i.reference_outward_pass_id).filter(Boolean).map(String))];
    const historyOutIds = [...new Set(historyTxns.filter((t) => t.module === 'outward_gate_passes').map((at) => String(at.record_id)).filter(Boolean))];
    const historyInIds = [...new Set(historyTxns.filter((t) => t.module === 'inward_gate_passes').map((at) => String(at.record_id)).filter(Boolean))];

    const [
      itemsRes,
      queueTxnsRes,
      docsRes,
      inwardItemsRes,
      inwardTxnsRes,
      refOutPassesRes,
      refOutItemsRes,
      historyPassesRes,
      historyInPassesRes,
    ] = await Promise.all([
      queueIds.length > 0
        ? supa.from('outward_gate_pass_items').select('*').in('outward_pass_id', queueIds)
        : Promise.resolve({ data: [] }),
      queueIds.length > 0
        ? supa
            .from('approval_transactions')
            .select('*')
            .eq('module', 'outward_gate_passes')
            .in('record_id', queueIds)
            .order('step_sequence', { ascending: true })
        : Promise.resolve({ data: [] }),
      queueIds.length > 0
        ? supa
            .from('asset_documents')
            .select('id, related_id')
            .eq('related_module', 'outward_gate_passes')
            .in('related_id', queueIds)
        : Promise.resolve({ data: [] }),
      inwardIds.length > 0
        ? supa.from('inward_gate_pass_items').select('*').in('inward_pass_id', inwardIds)
        : Promise.resolve({ data: [] }),
      inwardIds.length > 0
        ? supa
            .from('approval_transactions')
            .select('*')
            .eq('module', 'inward_gate_passes')
            .in('record_id', inwardIds)
            .order('step_sequence', { ascending: true })
        : Promise.resolve({ data: [] }),
      refOutIdsForInward.length > 0
        ? supa.from('outward_gate_passes').select('*').in('id', refOutIdsForInward)
        : Promise.resolve({ data: [] }),
      refOutIdsForInward.length > 0
        ? supa.from('outward_gate_pass_items').select('*').in('outward_pass_id', refOutIdsForInward)
        : Promise.resolve({ data: [] }),
      historyOutIds.length > 0
        ? supa.from('outward_gate_passes').select('id, pass_number').in('id', historyOutIds)
        : Promise.resolve({ data: [] }),
      historyInIds.length > 0
        ? supa.from('inward_gate_passes').select('id, pass_number').in('id', historyInIds)
        : Promise.resolve({ data: [] }),
    ]);

    const items = (itemsRes.data || []) as Array<Record<string, unknown>>;
    const queueTxns = (queueTxnsRes.data || []) as Array<Record<string, unknown>>;
    const docs = (docsRes.data || []) as Array<Record<string, unknown>>;
    const inwardItems = (inwardItemsRes.data || []) as Array<Record<string, unknown>>;
    const inwardTxns = (inwardTxnsRes.data || []) as Array<Record<string, unknown>>;
    const refOutPasses = (refOutPassesRes.data || []) as Array<Record<string, unknown>>;
    const refOutItems = (refOutItemsRes.data || []) as Array<Record<string, unknown>>;
    const historyPasses = (historyPassesRes.data || []) as Array<Record<string, unknown>>;
    const historyInPasses = (historyInPassesRes.data || []) as Array<Record<string, unknown>>;

    const dM = indexBy(depts);
    const pM = indexBy(profiles);
    const opM = indexBy(purposes);
    const vM = indexBy(vendors);
    const itM = indexBy(inTypes);
    const passM = indexBy(historyPasses);
    const inPassM = indexBy(historyInPasses);
    const refOutM = indexBy(refOutPasses);
    const refOutItemM = indexBy(refOutItems);

    const docsCountByPass = new Map<string, number>();
    for (const doc of docs) {
      const rid = String(doc.related_id || '');
      if (rid) docsCountByPass.set(rid, (docsCountByPass.get(rid) || 0) + 1);
    }

    const itemsByPass = new Map<string, Array<Record<string, unknown>>>();
    for (const it of items) {
      const pid = String(it.outward_pass_id);
      const list = itemsByPass.get(pid) || [];
      list.push({
        ...it,
        movement_classification: it.movement_classification || 'returnable',
        vendor_name: it.vendor_id ? vM.get(String(it.vendor_id))?.name ?? null : null,
      });
      itemsByPass.set(pid, list);
    }

    const stepsByPass = new Map<string, Array<Record<string, unknown>>>();
    for (const at of queueTxns) {
      const rid = String(at.record_id);
      const list = stepsByPass.get(rid) || [];
      list.push({
        ...at,
        approver_name: at.approver_id ? pM.get(String(at.approver_id))?.employee_name ?? null : null,
      });
      stepsByPass.set(rid, list);
    }

    const queue = queuePasses.map((o) => {
      const pItems = itemsByPass.get(String(o.id)) || [];
      const retItems = pItems.filter((i) => String(i.movement_classification || 'returnable') !== 'non_returnable');
      const nonRetItems = pItems.filter((i) => String(i.movement_classification || 'returnable') === 'non_returnable');
      const totalQty = pItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
      const totalRetQty = retItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
      const totalNonRetQty = nonRetItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
      const totalExpRetQty = retItems.reduce(
        (s, i) => s + Number(i.expected_return_quantity ?? i.quantity_outward ?? 0),
        0
      );
      const hasRet = totalRetQty > 0;
      const hasNonRet = totalNonRetQty > 0;

      return {
        ...o,
        department_name: dM.get(String(o.requesting_department_id))?.name ?? null,
        requested_by_name: pM.get(String(o.requested_by))?.employee_name ?? null,
        vendor_name: o.vendor_id ? vM.get(String(o.vendor_id))?.name ?? null : null,
        purpose_name: opM.get(String(o.purpose_id))?.name ?? null,
        total_qty: totalQty,
        total_returnable_qty: totalRetQty,
        total_non_returnable_qty: totalNonRetQty,
        total_expected_return_qty: totalExpRetQty,
        has_returnable: hasRet,
        has_non_returnable: hasNonRet,
        movement_category: hasRet && hasNonRet ? 'Mixed' : hasNonRet ? 'Non-Returnable' : 'Returnable',
        attachments_count: docsCountByPass.get(String(o.id)) || 0,
        items: pItems,
        steps: stepsByPass.get(String(o.id)) || [],
      };
    });

    const inwardQueue = inwardQueuePasses.map((igp) => {
      const refOut = igp.reference_outward_pass_id ? refOutM.get(String(igp.reference_outward_pass_id)) : undefined;
      const iItems = inwardItems
        .filter((ii) => String(ii.inward_pass_id) === String(igp.id))
        .map((ii) => {
          const orig = ii.outward_item_id ? refOutItemM.get(String(ii.outward_item_id)) : undefined;
          const origQty = orig ? Number(orig.quantity_outward || 0) : 0;
          const prevRetQty = orig ? Number(orig.quantity_returned || 0) : 0;
          const recAcc = Number(ii.quantity_accepted || 0);
          const remPend = orig ? Math.max(0, origQty - prevRetQty - recAcc) : 0;
          return {
            ...ii,
            original_outward_qty: origQty,
            previously_returned_qty: prevRetQty,
            remaining_pending_qty: remPend,
          };
        });
      const iSteps = inwardTxns
        .filter((t) => String(t.record_id) === String(igp.id))
        .map((at) => ({
          ...at,
          approver_name: at.approver_id ? pM.get(String(at.approver_id))?.employee_name ?? null : null,
        }));
      return {
        ...igp,
        department_name: dM.get(String(igp.receiving_department_id))?.name ?? null,
        vendor_name: igp.vendor_id ? vM.get(String(igp.vendor_id))?.name ?? null : null,
        received_by_name: pM.get(String(igp.received_by))?.employee_name ?? null,
        inward_type_name: itM.get(String(igp.inward_type_id))?.name ?? null,
        reference_outward_pass_number: refOut?.pass_number ?? null,
        reference_outward_date: refOut?.outward_date ?? null,
        reference_outward_department_name: refOut?.requesting_department_id
          ? dM.get(String(refOut.requesting_department_id))?.name ?? null
          : null,
        reference_outward_destination: refOut?.destination_name ?? null,
        items: iItems,
        steps: iSteps,
      };
    });

    const history = historyTxns.map((at) => ({
      ...at,
      approver_name: at.approver_id ? pM.get(String(at.approver_id))?.employee_name ?? null : null,
      pass_number:
        at.module === 'inward_gate_passes'
          ? inPassM.get(String(at.record_id))?.pass_number ?? null
          : passM.get(String(at.record_id))?.pass_number ?? null,
    }));

    res.json({ queue, inwardQueue, history });
    return;
  }

  const outwardPending = db
    .prepare(
      `SELECT ogp.*, d.name AS department_name, p.employee_name AS requested_by_name,
              v.name AS vendor_name, op.name AS purpose_name
       FROM outward_gate_passes ogp
       LEFT JOIN departments d ON d.id = ogp.requesting_department_id
       LEFT JOIN profiles p ON p.id = ogp.requested_by
       LEFT JOIN vendors v ON v.id = ogp.vendor_id
       LEFT JOIN outward_purposes op ON op.id = ogp.purpose_id
       WHERE ogp.approval_status IN ('Pending Approval', 'In Review')
       ORDER BY ogp.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const outwardItemsAll = db
    .prepare(
      `SELECT oi.*, v.name AS vendor_name
       FROM outward_gate_pass_items oi
       LEFT JOIN vendors v ON v.id = oi.vendor_id`
    )
    .all() as Array<Record<string, unknown>>;

  const docCountsRows = db
    .prepare(
      `SELECT related_id, COUNT(*) AS cnt FROM asset_documents
       WHERE related_module = 'outward_gate_passes' AND related_id IS NOT NULL
       GROUP BY related_id`
    )
    .all() as Array<{ related_id: string; cnt: number }>;
  const docCountMap = new Map(docCountsRows.map((r) => [r.related_id, r.cnt]));

  const steps = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       WHERE at.module = 'outward_gate_passes'
       ORDER BY at.step_sequence ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const queue = outwardPending.map((o) => {
    const pItems: Array<Record<string, unknown>> = outwardItemsAll
      .filter((i) => String(i.outward_pass_id) === String(o.id))
      .map((i) => ({ ...i, movement_classification: i.movement_classification || 'returnable' }));
    const retItems = pItems.filter((i) => i.movement_classification !== 'non_returnable');
    const nonRetItems = pItems.filter((i) => i.movement_classification === 'non_returnable');
    const totalQty = pItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
    const totalRetQty = retItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
    const totalNonRetQty = nonRetItems.reduce((s, i) => s + Number(i.quantity_outward || 0), 0);
    const totalExpRetQty = retItems.reduce(
      (s, i) => s + Number(i.expected_return_quantity ?? i.quantity_outward ?? 0),
      0
    );
    const hasRet = totalRetQty > 0;
    const hasNonRet = totalNonRetQty > 0;

    return {
      ...o,
      total_qty: totalQty,
      total_returnable_qty: totalRetQty,
      total_non_returnable_qty: totalNonRetQty,
      total_expected_return_qty: totalExpRetQty,
      has_returnable: hasRet,
      has_non_returnable: hasNonRet,
      movement_category: hasRet && hasNonRet ? 'Mixed' : hasNonRet ? 'Non-Returnable' : 'Returnable',
      attachments_count: docCountMap.get(String(o.id)) || 0,
      items: pItems,
      steps: steps.filter((s) => s.record_id === o.id),
    };
  });

  const inwardPending = db
    .prepare(
      `SELECT igp.*, d.name AS department_name, v.name AS vendor_name,
              p.employee_name AS received_by_name, it.name AS inward_type_name,
              ogp.pass_number AS reference_outward_pass_number,
              ogp.outward_date AS reference_outward_date,
              ogp.destination_name AS reference_outward_destination,
              od.name AS reference_outward_department_name
       FROM inward_gate_passes igp
       LEFT JOIN departments d ON d.id = igp.receiving_department_id
       LEFT JOIN vendors v ON v.id = igp.vendor_id
       LEFT JOIN profiles p ON p.id = igp.received_by
       LEFT JOIN inward_types it ON it.id = igp.inward_type_id
       LEFT JOIN outward_gate_passes ogp ON ogp.id = igp.reference_outward_pass_id
       LEFT JOIN departments od ON od.id = ogp.requesting_department_id
       WHERE igp.approval_status IN ('Pending Approval', 'In Review')
       ORDER BY igp.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const inwardSteps = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       WHERE at.module = 'inward_gate_passes'
       ORDER BY at.step_sequence ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const inwardQueue = inwardPending.map((igp) => {
    const iItems = db
      .prepare(
        `SELECT ii.*,
                COALESCE(oi.quantity_outward, 0) AS original_outward_qty,
                COALESCE(oi.quantity_returned, 0) AS previously_returned_qty
         FROM inward_gate_pass_items ii
         LEFT JOIN outward_gate_pass_items oi ON oi.id = ii.outward_item_id
         WHERE ii.inward_pass_id = ?`
      )
      .all(String(igp.id)) as Array<Record<string, unknown>>;

    return {
      ...igp,
      items: iItems.map((ii) => ({
        ...ii,
        remaining_pending_qty: Math.max(
          0,
          Number(ii.original_outward_qty || 0) - Number(ii.previously_returned_qty || 0) - Number(ii.quantity_accepted || 0)
        ),
      })),
      steps: inwardSteps.filter((s) => s.record_id === igp.id),
    };
  });

  const history = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name,
              COALESCE(ogp.pass_number, igp.pass_number) AS pass_number
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       LEFT JOIN outward_gate_passes ogp ON at.module = 'outward_gate_passes' AND ogp.id = at.record_id
       LEFT JOIN inward_gate_passes igp ON at.module = 'inward_gate_passes' AND igp.id = at.record_id
       WHERE at.decision != 'Pending'
       ORDER BY at.decided_at DESC LIMIT 100`
    )
    .all();

  res.json({ queue, inwardQueue, history });
});

opsRouter.get('/approvals/context/:module/:recordId', requirePermission('approvals', 'view'), async (req, res) => {
  const { module, recordId } = req.params;
  if (module !== 'outward_gate_passes' && module !== 'inward_gate_passes') {
    res.status(400).json({ error: 'Unsupported module for approval context.' });
    return;
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    let deptId: string | null = null;
    let vendorId: string | null = null;
    let assetIds: string[] = [];

    if (module === 'outward_gate_passes') {
      const [{ data: pass }, { data: items }] = await Promise.all([
        supa.from('outward_gate_passes').select('requesting_department_id, vendor_id').eq('id', recordId).maybeSingle(),
        supa.from('outward_gate_pass_items').select('asset_id').eq('outward_pass_id', recordId),
      ]);
      if (!pass) {
        res.status(404).json({ error: 'Gate pass not found.' });
        return;
      }
      deptId = pass.requesting_department_id ? String(pass.requesting_department_id) : null;
      vendorId = pass.vendor_id ? String(pass.vendor_id) : null;
      assetIds = [...new Set((items || []).map((i) => i.asset_id).filter(Boolean).map(String))];
    } else {
      const [{ data: pass }, { data: items }] = await Promise.all([
        supa.from('inward_gate_passes').select('receiving_department_id, vendor_id').eq('id', recordId).maybeSingle(),
        supa.from('inward_gate_pass_items').select('asset_id').eq('inward_pass_id', recordId),
      ]);
      if (!pass) {
        res.status(404).json({ error: 'Inward gate pass not found.' });
        return;
      }
      deptId = pass.receiving_department_id ? String(pass.receiving_department_id) : null;
      vendorId = pass.vendor_id ? String(pass.vendor_id) : null;
      assetIds = [...new Set((items || []).map((i) => i.asset_id).filter(Boolean).map(String))];
    }

    const docOrFilters = [`and(related_module.eq.${module},related_id.eq.${recordId})`];
    if (assetIds.length > 0) docOrFilters.push(`asset_id.in.(${assetIds.join(',')})`);

    const [docsRes, outItemHistRes, repHistRes, prevOutRes, deptOutRes, deptInRes, depts, vendors] = await Promise.all([
      supa.from('asset_documents').select('*').or(docOrFilters.join(',')).order('created_at', { ascending: false }),
      assetIds.length > 0
        ? supa
            .from('outward_gate_pass_items')
            .select('outward_pass_id, asset_id, asset_name, quantity_outward, quantity_returned, movement_classification, purpose_name')
            .in('asset_id', assetIds)
            .limit(40)
        : Promise.resolve({ data: [] }),
      assetIds.length > 0
        ? supa
            .from('repair_requests')
            .select('id, repair_number, asset_id, issue_description, estimated_cost, actual_cost, approval_status, created_at')
            .in('asset_id', assetIds)
            .order('created_at', { ascending: false })
            .limit(20)
        : Promise.resolve({ data: [] }),
      vendorId
        ? supa
            .from('outward_gate_passes')
            .select('id, pass_number, outward_date, destination_name, approval_status, return_status')
            .eq('vendor_id', vendorId)
            .neq('id', recordId)
            .order('outward_date', { ascending: false })
            .limit(15)
        : Promise.resolve({ data: [] }),
      deptId
        ? supa
            .from('outward_gate_passes')
            .select('id, pass_number, outward_date, destination_name, approval_status, return_status, has_non_returnable')
            .eq('requesting_department_id', deptId)
            .neq('id', recordId)
            .order('outward_date', { ascending: false })
            .limit(20)
        : Promise.resolve({ data: [] }),
      deptId
        ? supa
            .from('inward_gate_passes')
            .select('id, pass_number, inward_date, vendor_id, approval_status')
            .eq('receiving_department_id', deptId)
            .neq('id', recordId)
            .order('inward_date', { ascending: false })
            .limit(15)
        : Promise.resolve({ data: [] }),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
    ]);

    const histPassIds = [...new Set((outItemHistRes.data || []).map((i) => String(i.outward_pass_id)).filter(Boolean))];
    const histPassesRes =
      histPassIds.length > 0
        ? await supa
            .from('outward_gate_passes')
            .select('id, pass_number, outward_date, destination_name, approval_status, return_status')
            .in('id', histPassIds)
        : { data: [] };
    const hpM = indexBy((histPassesRes.data || []) as Array<Record<string, unknown>>);
    const vM = indexBy(vendors);

    const assetHistory = [
      ...(outItemHistRes.data || []).map((oi) => {
        const p = hpM.get(String(oi.outward_pass_id));
        return {
          event_type: 'Gate Movement',
          reference_no: p?.pass_number ?? 'OUT',
          event_date: p?.outward_date ?? null,
          asset_name: oi.asset_name,
          classification: oi.movement_classification || 'returnable',
          summary: `${oi.purpose_name || 'Movement'} (${oi.quantity_outward} out, ${oi.quantity_returned} ret) to ${p?.destination_name || 'External'}`,
          status: p?.approval_status ?? null,
        };
      }),
      ...(repHistRes.data || []).map((r) => ({
        event_type: 'Repair Ticket',
        reference_no: r.repair_number,
        event_date: String(r.created_at || '').slice(0, 10),
        asset_name: null,
        classification: 'repair',
        summary: r.issue_description,
        status: r.approval_status,
      })),
    ].sort((a, b) => String(b.event_date || '').localeCompare(String(a.event_date || '')));

    const deptName = deptId ? depts.find((d) => String(d.id) === deptId)?.name ?? null : null;
    const departmentMovementHistory = [
      ...(deptOutRes.data || []).map((p) => ({
        direction: 'Outward',
        pass_number: p.pass_number,
        movement_date: p.outward_date,
        department_name: deptName,
        counterparty: p.destination_name,
        approval_status: p.approval_status,
        return_status: p.return_status,
      })),
      ...(deptInRes.data || []).map((p) => ({
        direction: 'Inward',
        pass_number: p.pass_number,
        movement_date: p.inward_date,
        department_name: deptName,
        counterparty: p.vendor_id ? vM.get(String(p.vendor_id))?.name ?? 'Vendor' : 'Internal',
        approval_status: p.approval_status,
        return_status: 'Inward Receipt',
      })),
    ].sort((a, b) => String(b.movement_date || '').localeCompare(String(a.movement_date || '')));

    res.json({
      attachments: docsRes.data || [],
      assetHistory,
      previousGatePasses: prevOutRes.data || [],
      departmentMovementHistory,
    });
    return;
  }

  let deptId: string | null = null;
  let vendorId: string | null = null;
  let assetIds: string[] = [];

  if (module === 'outward_gate_passes') {
    const pass = db.prepare('SELECT requesting_department_id, vendor_id FROM outward_gate_passes WHERE id = ?').get(recordId) as
      | { requesting_department_id: string; vendor_id: string | null }
      | undefined;
    if (!pass) {
      res.status(404).json({ error: 'Gate pass not found.' });
      return;
    }
    deptId = pass.requesting_department_id;
    vendorId = pass.vendor_id;
    assetIds = (
      db.prepare('SELECT DISTINCT asset_id FROM outward_gate_pass_items WHERE outward_pass_id = ? AND asset_id IS NOT NULL').all(recordId) as Array<{ asset_id: string }>
    ).map((r) => r.asset_id);
  } else {
    const pass = db.prepare('SELECT receiving_department_id, vendor_id FROM inward_gate_passes WHERE id = ?').get(recordId) as
      | { receiving_department_id: string; vendor_id: string | null }
      | undefined;
    if (!pass) {
      res.status(404).json({ error: 'Inward gate pass not found.' });
      return;
    }
    deptId = pass.receiving_department_id;
    vendorId = pass.vendor_id;
    assetIds = (
      db.prepare('SELECT DISTINCT asset_id FROM inward_gate_pass_items WHERE inward_pass_id = ? AND asset_id IS NOT NULL').all(recordId) as Array<{ asset_id: string }>
    ).map((r) => r.asset_id);
  }

  const placeholders = assetIds.map(() => '?').join(',');
  const attachments = assetIds.length > 0
    ? db
        .prepare(
          `SELECT * FROM asset_documents
           WHERE (related_module = ? AND related_id = ?) OR asset_id IN (${placeholders})
           ORDER BY created_at DESC`
        )
        .all(module, recordId, ...assetIds)
    : db
        .prepare('SELECT * FROM asset_documents WHERE related_module = ? AND related_id = ? ORDER BY created_at DESC')
        .all(module, recordId);

  const assetHistory = assetIds.length > 0
    ? db
        .prepare(
          `SELECT 'Gate Movement' AS event_type, ogp.pass_number AS reference_no, ogp.outward_date AS event_date,
                  oi.asset_name, COALESCE(oi.movement_classification, 'returnable') AS classification,
                  (COALESCE(oi.purpose_name, 'Movement') || ' (' || oi.quantity_outward || ' out, ' || oi.quantity_returned || ' ret) to ' || ogp.destination_name) AS summary,
                  ogp.approval_status AS status
           FROM outward_gate_pass_items oi
           JOIN outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
           WHERE oi.asset_id IN (${placeholders})
           UNION ALL
           SELECT 'Repair Ticket' AS event_type, r.repair_number AS reference_no, substr(r.created_at, 1, 10) AS event_date,
                  a.asset_name, 'repair' AS classification, r.issue_description AS summary, r.approval_status AS status
           FROM repair_requests r
           JOIN assets a ON a.id = r.asset_id
           WHERE r.asset_id IN (${placeholders})
           ORDER BY event_date DESC LIMIT 40`
        )
        .all(...assetIds, ...assetIds)
    : [];

  const previousGatePasses = vendorId
    ? db
        .prepare(
          `SELECT id, pass_number, outward_date, destination_name, approval_status, return_status
           FROM outward_gate_passes WHERE vendor_id = ? AND id != ?
           ORDER BY outward_date DESC LIMIT 15`
        )
        .all(vendorId, recordId)
    : [];

  const departmentMovementHistory = deptId
    ? db
        .prepare(
          `SELECT 'Outward' AS direction, ogp.pass_number, ogp.outward_date AS movement_date,
                  d.name AS department_name, ogp.destination_name AS counterparty,
                  ogp.approval_status, ogp.return_status
           FROM outward_gate_passes ogp
           LEFT JOIN departments d ON d.id = ogp.requesting_department_id
           WHERE ogp.requesting_department_id = ? AND ogp.id != ?
           UNION ALL
           SELECT 'Inward' AS direction, igp.pass_number, igp.inward_date AS movement_date,
                  d.name AS department_name, COALESCE(v.name, 'Internal') AS counterparty,
                  igp.approval_status, 'Inward Receipt' AS return_status
           FROM inward_gate_passes igp
           LEFT JOIN departments d ON d.id = igp.receiving_department_id
           LEFT JOIN vendors v ON v.id = igp.vendor_id
           WHERE igp.receiving_department_id = ? AND igp.id != ?
           ORDER BY movement_date DESC LIMIT 25`
        )
        .all(deptId, recordId, deptId, recordId)
    : [];

  res.json({ attachments, assetHistory, previousGatePasses, departmentMovementHistory });
});

opsRouter.post('/approvals/decide', requirePermission('approvals', 'approve'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    module: z.enum(['outward_gate_passes', 'inward_gate_passes']),
    record_id: z.string().min(1),
    decision: z.enum(['Approved', 'Rejected', 'Sent Back']),
    remarks: z.string().trim().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid approval decision.' });
    return;
  }
  const d = parsed.data;

  const supa = getSupabaseAdmin();
  if (supa) {
    if (d.module === 'inward_gate_passes') {
      const [{ data: inPass }, { data: inItems }] = await Promise.all([
        supa.from('inward_gate_passes').select('*').eq('id', d.record_id).maybeSingle(),
        supa.from('inward_gate_pass_items').select('*').eq('inward_pass_id', d.record_id),
      ]);
      if (!inPass) {
        res.status(404).json({ error: 'Inward gate pass not found.' });
        return;
      }
      if (String(inPass.received_by) === req.user!.id) {
        res.status(403).json({
          error: 'Compliance block: You cannot approve or authorize your own inward receipt.',
        });
        return;
      }

      const { data: pendingSteps } = await supa
        .from('approval_transactions')
        .select('*')
        .eq('module', 'inward_gate_passes')
        .eq('record_id', d.record_id)
        .eq('decision', 'Pending')
        .order('step_sequence', { ascending: true });

      if (!pendingSteps || pendingSteps.length === 0) {
        res.status(400).json({ error: 'No pending approval steps remain for this inward pass.' });
        return;
      }
      const currentStep = pendingSteps[0];
      const isSuperOrHospAdmin = req.user!.role_code === 'SUPER_ADMIN' || req.user!.role_code === 'HOSP_ADMIN';
      if (!isSuperOrHospAdmin && String(currentStep.approver_role_name) !== req.user!.role_name) {
        res.status(403).json({ error: `Current step requires '${currentStep.approver_role_name}' authorization.` });
        return;
      }

      const now = nowIsoIst();
      const { error: stepErr } = await supa
        .from('approval_transactions')
        .update({
          decision: d.decision,
          approver_id: req.user!.id,
          remarks: d.remarks || null,
          decided_at: now,
        })
        .eq('id', currentStep.id);
      if (stepErr) {
        res.status(400).json({ error: stepErr.message });
        return;
      }

      const [depts, vendors] = await Promise.all([
        supaCachedSelect<{ id: string; name: string }>(supa, 'departments', 'id, name', 60_000),
        supaCachedSelect<{ id: string; name: string }>(supa, 'vendors', 'id, name', 30_000),
      ]);
      const deptName = depts.find((dp) => dp.id === String(inPass.receiving_department_id))?.name || 'Department';
      const vendorName = inPass.vendor_id
        ? vendors.find((v) => v.id === String(inPass.vendor_id))?.name || 'Vendor'
        : 'Vendor / Internal';
      const emailItems: EmailEventItem[] = ((inItems || []) as Array<Record<string, unknown>>).map((ii) => ({
        asset_name: String(ii.asset_name),
        quantity: Number(ii.quantity_accepted || ii.quantity_received || 0),
        classification: 'returnable',
        purpose: `Condition: ${ii.condition_on_return || 'Good'}`,
        destination: vendorName,
      }));

      if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
        await Promise.all([
          supa
            .from('inward_gate_passes')
            .update({ approval_status: d.decision, approval_remarks: d.remarks || null, updated_at: now })
            .eq('id', d.record_id),
          supaCreateNotification(supa, {
            recipientUserId: String(inPass.received_by),
            type: 'Approval Alert',
            title: `Inward Request ${d.decision}: ${inPass.pass_number}`,
            message: `${req.user!.employee_name} marked Inward ${inPass.pass_number} as ${d.decision}. ${d.remarks || ''}`,
            module: 'inward',
            recordId: d.record_id,
          }),
          supaWriteAuditLog(supa, {
            userId: req.user!.id,
            username: req.user!.username,
            action: `INWARD_${d.decision.toUpperCase().replace(' ', '_')}`,
            module: 'Approval Management',
            recordId: d.record_id,
            newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
            ipAddress: req.ip,
          }),
        ]);
        await enqueueEmailEvent({
          eventKey: d.decision === 'Rejected' ? 'outward_rejected' : 'outward_sent_back',
          eventTitle: `Inward Gate Pass ${d.decision}`,
          relatedModule: 'inward_gate_passes',
          relatedId: d.record_id,
          passNumber: String(inPass.pass_number),
          departmentId: String(inPass.receiving_department_id),
          departmentName: deptName,
          requesterId: String(inPass.received_by),
          vendorId: inPass.vendor_id ? String(inPass.vendor_id) : null,
          destinationName: vendorName,
          statusText: `${d.decision} by ${req.user!.employee_name}`,
          summaryMessage: `Inward Gate Pass ${inPass.pass_number} was marked as ${d.decision} at Step ${currentStep.step_sequence}.`,
          remarksText: d.remarks,
          items: emailItems,
        });
      } else {
        const remainingCount = pendingSteps.length - 1;
        if (remainingCount === 0) {
          const { error: uErr } = await supa
            .from('inward_gate_passes')
            .update({
              approval_status: 'Verified & Accepted',
              security_verified_by: inPass.security_verified_by || req.user!.id,
              security_verified_at: inPass.security_verified_at || now,
              approved_by: req.user!.id,
              approved_at: now,
              approval_remarks: d.remarks || null,
              updated_at: now,
            })
            .eq('id', d.record_id);
          if (uErr) {
            res.status(400).json({ error: uErr.message });
            return;
          }

          if (inPass.reference_outward_pass_id) {
            const returnTxnId = crypto.randomUUID();
            await supa.from('asset_return_transactions').insert({
              id: returnTxnId,
              outward_pass_id: String(inPass.reference_outward_pass_id),
              inward_pass_id: d.record_id,
              return_date: String(inPass.inward_date || todayDateIst()),
              recorded_by: req.user!.id,
              remarks: d.remarks || inPass.remarks || null,
            });
            const rItems = ((inItems || []) as Array<Record<string, unknown>>)
              .filter((ii) => Boolean(ii.outward_item_id))
              .map((ii) => ({
                id: crypto.randomUUID(),
                return_transaction_id: returnTxnId,
                outward_item_id: String(ii.outward_item_id),
                quantity_returned: Number(ii.quantity_accepted || 0),
                quantity_rejected: Number(ii.quantity_rejected || 0),
                condition_status: String(ii.condition_on_return || 'Good'),
                serial_numbers_reconciled: ii.serial_number ? String(ii.serial_number) : null,
              }));
            if (rItems.length > 0) await supa.from('asset_return_items').insert(rItems);

            const [outItemsRes, assetStatuses, repStatuses] = await Promise.all([
              supa
                .from('outward_gate_pass_items')
                .select('asset_id, quantity_outward, quantity_returned, movement_classification')
                .eq('outward_pass_id', String(inPass.reference_outward_pass_id)),
              supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000),
              supaCachedSelect<{ id: string; code: string }>(supa, 'repair_statuses', 'id, code', 60_000),
            ]);
            const retOutItems = (outItemsRes.data || []).filter(
              (r) => String(r.movement_classification || 'returnable') !== 'non_returnable'
            );
            const totalOut = retOutItems.reduce((s, r) => s + Number(r.quantity_outward || 0), 0);
            const totalRet = retOutItems.reduce((s, r) => s + Number(r.quantity_returned || 0), 0);
            if (totalOut - totalRet <= 0 && retOutItems.length > 0) {
              const activeStatus = assetStatuses.find((s) => s.code === 'ACT');
              const assetIdsToActivate = [...new Set(retOutItems.map((oi) => oi.asset_id).filter(Boolean).map(String))];
              if (activeStatus && assetIdsToActivate.length > 0) {
                await supa.from('assets').update({ status_id: activeStatus.id, updated_at: now }).in('id', assetIdsToActivate);
              }
              const compStatus = repStatuses.find((s) => s.code === 'COMPLETED');
              if (compStatus) {
                await supa
                  .from('repair_requests')
                  .update({ inward_pass_id: d.record_id, repair_status_id: compStatus.id, completed_at: now, updated_at: now })
                  .eq('outward_pass_id', String(inPass.reference_outward_pass_id));
              }
            }
          }

          await Promise.all([
            supaCreateNotification(supa, {
              recipientUserId: String(inPass.received_by),
              type: 'Inward Receipt',
              title: `Inward Approved & Reconciled: ${inPass.pass_number}`,
              message: `Final approval completed by ${req.user!.employee_name}.`,
              module: 'inward',
              recordId: d.record_id,
            }),
            supaWriteAuditLog(supa, {
              userId: req.user!.id,
              username: req.user!.username,
              action: 'INWARD_APPROVED',
              module: 'Approval Management',
              recordId: d.record_id,
              newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
              ipAddress: req.ip,
            }),
          ]);
          await enqueueEmailEvent({
            eventKey: 'inward_verified',
            eventTitle: 'Inward Gate Pass Approved & Return Reconciled',
            relatedModule: 'inward_gate_passes',
            relatedId: d.record_id,
            passNumber: String(inPass.pass_number),
            departmentId: String(inPass.receiving_department_id),
            departmentName: deptName,
            requesterId: String(inPass.received_by),
            vendorId: inPass.vendor_id ? String(inPass.vendor_id) : null,
            destinationName: vendorName,
            statusText: 'Verified & Accepted',
            summaryMessage: `Inward Gate Pass ${inPass.pass_number} received final approval from ${req.user!.employee_name} and return balances were reconciled.`,
            remarksText: d.remarks,
            items: emailItems,
          });
        } else {
          const nextStep = pendingSteps[1];
          await Promise.all([
            supa.from('inward_gate_passes').update({ approval_status: 'In Review', updated_at: now }).eq('id', d.record_id),
            supaCreateNotification(supa, {
              recipientRole: String(nextStep.approver_role_name),
              type: 'Approval Alert',
              title: `Next Inward Approval: ${inPass.pass_number}`,
              message: `Step ${nextStep.step_sequence} (${nextStep.approver_role_name}) pending for ${inPass.pass_number}.`,
              module: 'approvals',
              recordId: d.record_id,
            }),
            supaWriteAuditLog(supa, {
              userId: req.user!.id,
              username: req.user!.username,
              action: 'INWARD_STEP_APPROVED',
              module: 'Approval Management',
              recordId: d.record_id,
              newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
              ipAddress: req.ip,
            }),
          ]);
          await enqueueEmailEvent({
            eventKey: 'outward_approval_required',
            eventTitle: 'Action Required: Inward Gate Pass Approval',
            relatedModule: 'inward_gate_passes',
            relatedId: d.record_id,
            passNumber: String(inPass.pass_number),
            departmentId: String(inPass.receiving_department_id),
            departmentName: deptName,
            requesterId: String(inPass.received_by),
            vendorId: inPass.vendor_id ? String(inPass.vendor_id) : null,
            destinationName: vendorName,
            statusText: `Awaiting Step ${nextStep.step_sequence} (${nextStep.approver_role_name})`,
            summaryMessage: `Step ${currentStep.step_sequence} approved. Inward Gate Pass ${inPass.pass_number} awaits ${nextStep.approver_role_name}.`,
            stepRoleNames: [String(nextStep.approver_role_name)],
            items: emailItems,
          });
        }
      }

      invalidateDashboardCache();
      res.json({ message: `Inward request ${d.decision.toLowerCase()} successfully.` });
      return;
    }

    // OUTWARD GATE PASS DECISION (Supabase)
    const [{ data: pass }, { data: passItemsRaw }, depts] = await Promise.all([
      supa.from('outward_gate_passes').select('*').eq('id', d.record_id).maybeSingle(),
      supa.from('outward_gate_pass_items').select('*').eq('outward_pass_id', d.record_id),
      supaCachedSelect<{ id: string; name: string }>(supa, 'departments', 'id, name', 60_000),
    ]);
    if (!pass) {
      res.status(404).json({ error: 'Outward request not found.' });
      return;
    }

    if (String(pass.requested_by) === req.user!.id) {
      res.status(403).json({
        error: 'Compliance block: You cannot approve, reject, or authorize your own request.',
      });
      return;
    }

    const { data: pendingSteps } = await supa
      .from('approval_transactions')
      .select('*')
      .eq('module', d.module)
      .eq('record_id', d.record_id)
      .eq('decision', 'Pending')
      .order('step_sequence', { ascending: true });

    if (!pendingSteps || pendingSteps.length === 0) {
      res.status(400).json({ error: 'No pending approval steps remain for this request.' });
      return;
    }

    const currentStep = pendingSteps[0];
    const isSuperOrHospAdmin = req.user!.role_code === 'SUPER_ADMIN' || req.user!.role_code === 'HOSP_ADMIN';
    if (!isSuperOrHospAdmin && String(currentStep.approver_role_name) !== req.user!.role_name) {
      res.status(403).json({
        error: `Current step requires '${currentStep.approver_role_name}' authorization.`,
      });
      return;
    }

    const now = nowIsoIst();
    const { error: stepErr } = await supa
      .from('approval_transactions')
      .update({
        decision: d.decision,
        approver_id: req.user!.id,
        remarks: d.remarks || null,
        decided_at: now,
      })
      .eq('id', currentStep.id);
    if (stepErr) {
      res.status(400).json({ error: stepErr.message });
      return;
    }

    const passItems = (passItemsRaw || []) as Array<Record<string, unknown>>;
    const hasReturnable = passItems.some((i) => String(i.movement_classification || 'returnable') !== 'non_returnable');
    const hasNonReturnable = passItems.some((i) => String(i.movement_classification || 'returnable') === 'non_returnable');
    const nonRetAssetIds = [...new Set(
      passItems
        .filter((i) => String(i.movement_classification || 'returnable') === 'non_returnable' && i.asset_id)
        .map((i) => String(i.asset_id))
    )];
    const deptName = depts.find((dp) => dp.id === String(pass.requesting_department_id))?.name || 'Department';
    const emailItems: EmailEventItem[] = passItems.map((it) => ({
      asset_name: String(it.asset_name),
      asset_code: it.asset_code ? String(it.asset_code) : null,
      quantity: Number(it.quantity_outward || 0),
      classification: String(it.movement_classification || 'returnable') === 'non_returnable' ? 'non_returnable' : 'returnable',
      purpose: String(it.non_returnable_purpose || it.purpose_name || ''),
      destination: String(it.destination_name || pass.destination_name || ''),
      expected_return_date: it.expected_return_date ? String(it.expected_return_date) : pass.expected_return_date ? String(pass.expected_return_date) : null,
      estimated_value: Number(it.estimated_value || 0),
    }));

    if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
      if (d.decision === 'Rejected' && nonRetAssetIds.length > 0) {
        const assetStatuses = await supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000);
        const actId = assetStatuses.find((s) => s.code === 'ACT')?.id;
        const pndDispId = assetStatuses.find((s) => s.code === 'PND_DISP')?.id;
        if (actId && pndDispId) {
          await supa
            .from('assets')
            .update({ status_id: actId, updated_at: now })
            .in('id', nonRetAssetIds)
            .eq('status_id', pndDispId);
        }
      }
      await Promise.all([
        supa
          .from('outward_gate_passes')
          .update({
            approval_status: d.decision,
            return_status: d.decision === 'Rejected' ? 'Rejected' : hasReturnable ? 'Sent Back' : 'Non-Returnable',
            updated_at: now,
          })
          .eq('id', d.record_id),
        supa
          .from('outward_gate_pass_items')
          .update({ lifecycle_status: d.decision })
          .eq('outward_pass_id', d.record_id),
        supaCreateNotification(supa, {
          recipientUserId: String(pass.requested_by),
          type: 'Approval Alert',
          title: `Outward Request ${d.decision}: ${pass.pass_number}`,
          message: `${req.user!.employee_name} marked ${pass.pass_number} as ${d.decision}. ${d.remarks || ''}`,
          module: 'outward',
          recordId: d.record_id,
        }),
        supaWriteAuditLog(supa, {
          userId: req.user!.id,
          username: req.user!.username,
          action: `OUTWARD_${d.decision.toUpperCase().replace(' ', '_')}`,
          module: 'Approval Management',
          recordId: d.record_id,
          newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
          ipAddress: req.ip,
        }),
      ]);

      await enqueueEmailEvent({
        eventKey: d.decision === 'Rejected' ? 'outward_rejected' : 'outward_sent_back',
        eventTitle: `Outward Gate Pass ${d.decision}`,
        relatedModule: 'outward_gate_passes',
        relatedId: d.record_id,
        passNumber: String(pass.pass_number),
        departmentId: String(pass.requesting_department_id),
        departmentName: deptName,
        requesterId: String(pass.requested_by),
        vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
        destinationName: String(pass.destination_name || ''),
        statusText: `${d.decision} at Step ${currentStep.step_sequence} (${currentStep.approver_role_name})`,
        summaryMessage: `Outward Gate Pass ${pass.pass_number} was marked as ${d.decision} by ${req.user!.employee_name}.`,
        remarksText: d.remarks,
        items: emailItems,
      });
    } else {
      const remainingCount = pendingSteps.length - 1;
      if (remainingCount === 0) {
        if (nonRetAssetIds.length > 0) {
          const assetStatuses = await supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000);
          const appDispId = assetStatuses.find((s) => s.code === 'APP_DISP')?.id;
          if (appDispId) {
            await supa.from('assets').update({ status_id: appDispId, updated_at: now }).in('id', nonRetAssetIds);
          }
        }
        const patch: Record<string, unknown> = {
          approval_status: 'Approved',
          approved_by: req.user!.id,
          updated_at: now,
        };
        await Promise.all([
          (async () => {
            const { error: uErr } = await supa
              .from('outward_gate_passes')
              .update({ ...patch, current_approval_step: Number(currentStep.step_sequence) })
              .eq('id', d.record_id);
            if (uErr && uErr.message.includes('current_approval_step')) {
              await supa.from('outward_gate_passes').update(patch).eq('id', d.record_id);
            }
          })(),
          supa
            .from('outward_gate_pass_items')
            .update({ lifecycle_status: 'Approved for Dispatch' })
            .eq('outward_pass_id', d.record_id),
          supaCreateNotification(supa, {
            recipientRole: 'Security Gate Operator',
            type: 'Approval Alert',
            title: `Ready for Gate Dispatch: ${pass.pass_number}`,
            message: `All approvals completed for ${pass.pass_number}. Ready for physical Security Gate verification.`,
            module: 'security_gate',
            recordId: d.record_id,
          }),
          supaWriteAuditLog(supa, {
            userId: req.user!.id,
            username: req.user!.username,
            action: 'OUTWARD_APPROVED',
            module: 'Approval Management',
            recordId: d.record_id,
            newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
            ipAddress: req.ip,
          }),
        ]);

        await enqueueEmailEvent({
          eventKey: 'outward_approved',
          eventTitle: 'Outward Gate Pass Approved — Ready for Security Gate',
          relatedModule: 'outward_gate_passes',
          relatedId: d.record_id,
          passNumber: String(pass.pass_number),
          departmentId: String(pass.requesting_department_id),
          departmentName: deptName,
          requesterId: String(pass.requested_by),
          vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
          destinationName: String(pass.destination_name || ''),
          statusText: 'Approved — Pending Security Gate Dispatch',
          summaryMessage: `All approval steps completed for Outward Gate Pass ${pass.pass_number}. Proceed to Security Gate for physical verification.`,
          remarksText: d.remarks,
          items: emailItems,
        });

        if (hasNonReturnable) {
          await enqueueEmailEvent({
            eventKey: 'non_returnable_approved',
            eventTitle: 'Non-Returnable Movement / Disposal Approved',
            relatedModule: 'outward_gate_passes',
            relatedId: d.record_id,
            passNumber: String(pass.pass_number),
            departmentId: String(pass.requesting_department_id),
            departmentName: deptName,
            requesterId: String(pass.requested_by),
            vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
            destinationName: String(pass.destination_name || ''),
            statusText: 'Approved for Permanent Dispatch / Disposal',
            summaryMessage: `Non-Returnable items on Gate Pass ${pass.pass_number} were approved for permanent dispatch by ${req.user!.employee_name}.`,
            remarksText: d.remarks,
            items: emailItems.filter((x) => x.classification === 'non_returnable'),
          });
        }
      } else {
        const nextStep = pendingSteps[1];
        const patch: Record<string, unknown> = {
          approval_status: 'In Review',
          updated_at: now,
        };
        await Promise.all([
          (async () => {
            const { error: uErr } = await supa
              .from('outward_gate_passes')
              .update({ ...patch, current_approval_step: Number(nextStep.step_sequence) })
              .eq('id', d.record_id);
            if (uErr && uErr.message.includes('current_approval_step')) {
              await supa.from('outward_gate_passes').update(patch).eq('id', d.record_id);
            }
          })(),
          supaCreateNotification(supa, {
            recipientRole: String(nextStep.approver_role_name),
            type: 'Approval Alert',
            title: `Next Approval Level: ${pass.pass_number}`,
            message: `Step ${nextStep.step_sequence} (${nextStep.approver_role_name}) pending for ${pass.pass_number}.`,
            module: 'approvals',
            recordId: d.record_id,
          }),
          supaWriteAuditLog(supa, {
            userId: req.user!.id,
            username: req.user!.username,
            action: 'OUTWARD_APPROVED',
            module: 'Approval Management',
            recordId: d.record_id,
            newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
            ipAddress: req.ip,
          }),
        ]);

        await enqueueEmailEvent({
          eventKey: 'outward_approval_required',
          eventTitle: 'Action Required: Outward Gate Pass Approval',
          relatedModule: 'outward_gate_passes',
          relatedId: d.record_id,
          passNumber: String(pass.pass_number),
          departmentId: String(pass.requesting_department_id),
          departmentName: deptName,
          requesterId: String(pass.requested_by),
          vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
          destinationName: String(pass.destination_name || ''),
          statusText: `Awaiting Step ${nextStep.step_sequence} (${nextStep.approver_role_name})`,
          summaryMessage: `Step ${currentStep.step_sequence} (${currentStep.approver_role_name}) approved. Outward Gate Pass ${pass.pass_number} now requires ${nextStep.approver_role_name} review.`,
          stepRoleNames: [String(nextStep.approver_role_name)],
          items: emailItems,
        });
      }
    }

    invalidateDashboardCache();
    res.json({ message: `Request ${d.decision.toLowerCase()} successfully.` });
    return;
  }

  // SQLITE PATH
  if (d.module === 'inward_gate_passes') {
    const inPass = db.prepare('SELECT * FROM inward_gate_passes WHERE id = ?').get(d.record_id) as
      | Record<string, unknown>
      | undefined;
    if (!inPass) {
      res.status(404).json({ error: 'Inward gate pass not found.' });
      return;
    }
    if (String(inPass.received_by) === req.user!.id) {
      res.status(403).json({ error: 'Compliance block: You cannot approve or authorize your own inward receipt.' });
      return;
    }
    const pendingSteps = db
      .prepare("SELECT * FROM approval_transactions WHERE module = 'inward_gate_passes' AND record_id = ? AND decision = 'Pending' ORDER BY step_sequence ASC")
      .all(d.record_id) as Array<Record<string, unknown>>;
    if (pendingSteps.length === 0) {
      res.status(400).json({ error: 'No pending approval steps remain for this inward pass.' });
      return;
    }
    const currentStep = pendingSteps[0];
    const isSuperOrHospAdmin = req.user!.role_code === 'SUPER_ADMIN' || req.user!.role_code === 'HOSP_ADMIN';
    if (!isSuperOrHospAdmin && String(currentStep.approver_role_name) !== req.user!.role_name) {
      res.status(403).json({ error: `Current step requires '${currentStep.approver_role_name}' authorization.` });
      return;
    }

    const inItems = db.prepare('SELECT * FROM inward_gate_pass_items WHERE inward_pass_id = ?').all(d.record_id) as Array<Record<string, unknown>>;
    const deptRow = db.prepare('SELECT name FROM departments WHERE id = ?').get(String(inPass.receiving_department_id)) as { name: string } | undefined;
    const vendorRow = inPass.vendor_id
      ? (db.prepare('SELECT name FROM vendors WHERE id = ?').get(String(inPass.vendor_id)) as { name: string } | undefined)
      : undefined;
    const vendorName = vendorRow?.name || 'Vendor / Internal';
    const now = nowIsoIst();
    let finalApproved = false;
    let nextStepRole = '';

    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('UPDATE approval_transactions SET decision = ?, approver_id = ?, remarks = ?, decided_at = ? WHERE id = ?').run(
        d.decision,
        req.user!.id,
        d.remarks || null,
        now,
        String(currentStep.id)
      );

      if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
        db.prepare('UPDATE inward_gate_passes SET approval_status = ?, approval_remarks = ?, updated_at = ? WHERE id = ?').run(
          d.decision,
          d.remarks || null,
          now,
          d.record_id
        );
        createNotification({
          recipientUserId: String(inPass.received_by),
          type: 'Approval Alert',
          title: `Inward Request ${d.decision}: ${inPass.pass_number}`,
          message: `${req.user!.employee_name} marked Inward ${inPass.pass_number} as ${d.decision}. ${d.remarks || ''}`,
          module: 'inward',
          recordId: d.record_id,
        });
      } else {
        const remainingCount = pendingSteps.length - 1;
        if (remainingCount === 0) {
          finalApproved = true;
          db.prepare(
            `UPDATE inward_gate_passes
             SET approval_status = 'Verified & Accepted',
                 security_verified_by = COALESCE(security_verified_by, ?),
                 security_verified_at = COALESCE(security_verified_at, ?),
                 approved_by = ?,
                 approved_at = ?,
                 approval_remarks = ?,
                 updated_at = ?
             WHERE id = ?`
          ).run(req.user!.id, now, req.user!.id, now, d.remarks || null, now, d.record_id);

          if (inPass.reference_outward_pass_id) {
            const refOutId = String(inPass.reference_outward_pass_id);
            const returnTxnId = crypto.randomUUID();
            db.prepare(
              'INSERT INTO asset_return_transactions (id, outward_pass_id, inward_pass_id, return_date, recorded_by, remarks) VALUES (?, ?, ?, ?, ?, ?)'
            ).run(returnTxnId, refOutId, d.record_id, String(inPass.inward_date || todayDateIst()), req.user!.id, d.remarks || null);

            for (const ii of inItems) {
              if (!ii.outward_item_id) continue;
              const outItem = db
                .prepare("SELECT id, asset_name, quantity_outward, quantity_returned, COALESCE(movement_classification, 'returnable') AS movement_classification FROM outward_gate_pass_items WHERE id = ?")
                .get(String(ii.outward_item_id)) as
                | { id: string; asset_name: string; quantity_outward: number; quantity_returned: number; movement_classification: string }
                | undefined;
              if (!outItem) throw new Error(`Referenced outward line item not found for '${ii.asset_name}'.`);
              if (outItem.movement_classification === 'non_returnable') {
                throw new Error(`Non-returnable outward items cannot be processed through Return Reconciliation ('${outItem.asset_name}').`);
              }
              const acc = Number(ii.quantity_accepted || 0);
              const pendingBal = outItem.quantity_outward - outItem.quantity_returned;
              if (acc > pendingBal) {
                throw new Error(`Excess return blocked for '${outItem.asset_name}': Accepted (${acc}) exceeds pending (${pendingBal}).`);
              }
              db.prepare('UPDATE outward_gate_pass_items SET quantity_returned = quantity_returned + ? WHERE id = ?').run(acc, outItem.id);
              db.prepare(
                'INSERT INTO asset_return_items (id, return_transaction_id, outward_item_id, quantity_returned, quantity_rejected, condition_status, serial_numbers_reconciled) VALUES (?, ?, ?, ?, ?, ?, ?)'
              ).run(
                crypto.randomUUID(),
                returnTxnId,
                outItem.id,
                acc,
                Number(ii.quantity_rejected || 0),
                String(ii.condition_on_return || 'Good'),
                ii.serial_number ? String(ii.serial_number) : null
              );
            }

            const totals = db
              .prepare(
                `SELECT COALESCE(SUM(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' THEN quantity_outward ELSE 0 END), 0) AS total_outward,
                        COALESCE(SUM(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' THEN quantity_returned ELSE 0 END), 0) AS total_returned
                 FROM outward_gate_pass_items WHERE outward_pass_id = ?`
              )
              .get(refOutId) as { total_outward: number; total_returned: number };
            const outPass = db.prepare('SELECT expected_return_date FROM outward_gate_passes WHERE id = ?').get(refOutId) as { expected_return_date: string | null };
            const pending = Math.max(0, totals.total_outward - totals.total_returned);
            let newRetStatus = 'Partially Returned';
            if (totals.total_outward <= 0) newRetStatus = 'Non-Returnable';
            else if (pending <= 0) newRetStatus = 'Fully Returned';
            else if (outPass.expected_return_date && outPass.expected_return_date < todayDateIst()) newRetStatus = 'Overdue';

            db.prepare('UPDATE outward_gate_passes SET return_status = ?, updated_at = ? WHERE id = ?').run(newRetStatus, now, refOutId);

            if (newRetStatus === 'Fully Returned') {
              const activeStatus = db.prepare("SELECT id FROM asset_statuses WHERE code='ACT'").get() as { id: string } | undefined;
              if (activeStatus) {
                const retOutAssets = db
                  .prepare("SELECT asset_id FROM outward_gate_pass_items WHERE outward_pass_id = ? AND asset_id IS NOT NULL AND COALESCE(movement_classification, 'returnable') = 'returnable'")
                  .all(refOutId) as Array<{ asset_id: string }>;
                for (const oi of retOutAssets) {
                  db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?').run(activeStatus.id, now, oi.asset_id);
                }
              }
              const compStatus = db.prepare("SELECT id FROM repair_statuses WHERE code='COMPLETED'").get() as { id: string } | undefined;
              if (compStatus) {
                db.prepare('UPDATE repair_requests SET inward_pass_id = ?, repair_status_id = ?, completed_at = ?, updated_at = ? WHERE outward_pass_id = ?').run(
                  d.record_id,
                  compStatus.id,
                  now,
                  now,
                  refOutId
                );
              }
            }
          }

          createNotification({
            recipientUserId: String(inPass.received_by),
            type: 'Inward Receipt',
            title: `Inward Approved & Reconciled: ${inPass.pass_number}`,
            message: `Final approval completed by ${req.user!.employee_name}.`,
            module: 'inward',
            recordId: d.record_id,
          });
        } else {
          const nextStep = pendingSteps[1];
          nextStepRole = String(nextStep.approver_role_name);
          db.prepare("UPDATE inward_gate_passes SET approval_status = 'In Review', updated_at = ? WHERE id = ?").run(now, d.record_id);
          createNotification({
            recipientRole: nextStepRole,
            type: 'Approval Alert',
            title: `Next Inward Approval: ${inPass.pass_number}`,
            message: `Step ${nextStep.step_sequence} (${nextStepRole}) pending for ${inPass.pass_number}.`,
            module: 'approvals',
            recordId: d.record_id,
          });
        }
      }

      writeAuditLog({
        userId: req.user!.id,
        username: req.user!.username,
        action: `INWARD_${d.decision.toUpperCase().replace(' ', '_')}`,
        module: 'Approval Management',
        recordId: d.record_id,
        newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
        ipAddress: req.ip,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(400).json({ error: err instanceof Error ? err.message : 'Inward approval failed.' });
      return;
    }

    const emailItems: EmailEventItem[] = inItems.map((ii) => ({
      asset_name: String(ii.asset_name),
      quantity: Number(ii.quantity_accepted || ii.quantity_received || 0),
      classification: 'returnable',
      purpose: `Condition: ${ii.condition_on_return || 'Good'}`,
      destination: vendorName,
    }));
    if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
      await enqueueEmailEvent({
        eventKey: d.decision === 'Rejected' ? 'outward_rejected' : 'outward_sent_back',
        eventTitle: `Inward Gate Pass ${d.decision}`,
        relatedModule: 'inward_gate_passes',
        relatedId: d.record_id,
        passNumber: String(inPass.pass_number),
        departmentId: String(inPass.receiving_department_id),
        departmentName: deptRow?.name || 'Department',
        requesterId: String(inPass.received_by),
        vendorId: inPass.vendor_id ? String(inPass.vendor_id) : null,
        destinationName: vendorName,
        statusText: `${d.decision} by ${req.user!.employee_name}`,
        summaryMessage: `Inward Gate Pass ${inPass.pass_number} was marked as ${d.decision}.`,
        remarksText: d.remarks,
        items: emailItems,
      });
    } else if (finalApproved) {
      await enqueueEmailEvent({
        eventKey: 'inward_verified',
        eventTitle: 'Inward Gate Pass Approved & Return Reconciled',
        relatedModule: 'inward_gate_passes',
        relatedId: d.record_id,
        passNumber: String(inPass.pass_number),
        departmentId: String(inPass.receiving_department_id),
        departmentName: deptRow?.name || 'Department',
        requesterId: String(inPass.received_by),
        vendorId: inPass.vendor_id ? String(inPass.vendor_id) : null,
        destinationName: vendorName,
        statusText: 'Verified & Accepted',
        summaryMessage: `Inward Gate Pass ${inPass.pass_number} received final approval and return balances were reconciled.`,
        remarksText: d.remarks,
        items: emailItems,
      });
    } else if (nextStepRole) {
      await enqueueEmailEvent({
        eventKey: 'outward_approval_required',
        eventTitle: 'Action Required: Inward Gate Pass Approval',
        relatedModule: 'inward_gate_passes',
        relatedId: d.record_id,
        passNumber: String(inPass.pass_number),
        departmentId: String(inPass.receiving_department_id),
        departmentName: deptRow?.name || 'Department',
        requesterId: String(inPass.received_by),
        vendorId: inPass.vendor_id ? String(inPass.vendor_id) : null,
        destinationName: vendorName,
        statusText: `Awaiting ${nextStepRole}`,
        summaryMessage: `Inward Gate Pass ${inPass.pass_number} awaits approval from ${nextStepRole}.`,
        stepRoleNames: [nextStepRole],
        items: emailItems,
      });
    }

    res.json({ message: `Inward request ${d.decision.toLowerCase()} successfully.` });
    return;
  }

  // OUTWARD GATE PASS DECISION (SQLite)
  const pass = db.prepare('SELECT * FROM outward_gate_passes WHERE id = ?').get(d.record_id) as
    | Record<string, unknown>
    | undefined;
  if (!pass) {
    res.status(404).json({ error: 'Outward request not found.' });
    return;
  }

  if (String(pass.requested_by) === req.user!.id) {
    res.status(403).json({
      error: 'Compliance block: You cannot approve, reject, or authorize your own request.',
    });
    return;
  }

  const pendingSteps = db
    .prepare(
      `SELECT * FROM approval_transactions
       WHERE module = ? AND record_id = ? AND decision = 'Pending'
       ORDER BY step_sequence ASC`
    )
    .all(d.module, d.record_id) as Array<Record<string, unknown>>;

  if (pendingSteps.length === 0) {
    res.status(400).json({ error: 'No pending approval steps remain for this request.' });
    return;
  }

  const currentStep = pendingSteps[0];
  const isSuperOrHospAdmin = req.user!.role_code === 'SUPER_ADMIN' || req.user!.role_code === 'HOSP_ADMIN';
  if (!isSuperOrHospAdmin && String(currentStep.approver_role_name) !== req.user!.role_name) {
    res.status(403).json({
      error: `Current step requires '${currentStep.approver_role_name}' authorization.`,
    });
    return;
  }

  const passItems = db.prepare('SELECT * FROM outward_gate_pass_items WHERE outward_pass_id = ?').all(d.record_id) as Array<Record<string, unknown>>;
  const hasReturnable = passItems.some((i) => String(i.movement_classification || 'returnable') !== 'non_returnable');
  const hasNonReturnable = passItems.some((i) => String(i.movement_classification || 'returnable') === 'non_returnable');
  const nonRetAssetIds = [...new Set(
    passItems
      .filter((i) => String(i.movement_classification || 'returnable') === 'non_returnable' && i.asset_id)
      .map((i) => String(i.asset_id))
  )];
  const now = nowIsoIst();
  let finalApproved = false;
  let nextStepRole = '';

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE approval_transactions
       SET decision = ?, approver_id = ?, remarks = ?, decided_at = ?
       WHERE id = ?`
    ).run(d.decision, req.user!.id, d.remarks || null, now, String(currentStep.id));

    if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
      if (d.decision === 'Rejected' && nonRetAssetIds.length > 0) {
        const actRow = db.prepare("SELECT id FROM asset_statuses WHERE code='ACT'").get() as { id: string } | undefined;
        const pndRow = db.prepare("SELECT id FROM asset_statuses WHERE code='PND_DISP'").get() as { id: string } | undefined;
        if (actRow && pndRow) {
          const revertStmt = db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ? AND status_id = ?');
          for (const aid of nonRetAssetIds) revertStmt.run(actRow.id, now, aid, pndRow.id);
        }
      }
      db.prepare(
        `UPDATE outward_gate_passes
         SET approval_status = ?, return_status = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        d.decision,
        d.decision === 'Rejected' ? 'Rejected' : hasReturnable ? 'Sent Back' : 'Non-Returnable',
        now,
        d.record_id
      );
      db.prepare('UPDATE outward_gate_pass_items SET lifecycle_status = ? WHERE outward_pass_id = ?').run(d.decision, d.record_id);

      createNotification({
        recipientUserId: String(pass.requested_by),
        type: 'Approval Alert',
        title: `Outward Request ${d.decision}: ${pass.pass_number}`,
        message: `${req.user!.employee_name} marked ${pass.pass_number} as ${d.decision}. ${d.remarks || ''}`,
        module: 'outward',
        recordId: d.record_id,
      });
    } else {
      const remainingCount = pendingSteps.length - 1;
      if (remainingCount === 0) {
        finalApproved = true;
        if (nonRetAssetIds.length > 0) {
          const appDisp = db.prepare("SELECT id FROM asset_statuses WHERE code='APP_DISP'").get() as { id: string } | undefined;
          if (appDisp) {
            const updAst = db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?');
            for (const aid of nonRetAssetIds) updAst.run(appDisp.id, now, aid);
          }
        }
        db.prepare(
          `UPDATE outward_gate_passes
           SET approval_status = 'Approved', approved_by = ?, current_approval_step = ?, updated_at = ?
           WHERE id = ?`
        ).run(req.user!.id, Number(currentStep.step_sequence), now, d.record_id);
        db.prepare("UPDATE outward_gate_pass_items SET lifecycle_status = 'Approved for Dispatch' WHERE outward_pass_id = ?").run(d.record_id);

        createNotification({
          recipientRole: 'Security Gate Operator',
          type: 'Approval Alert',
          title: `Ready for Gate Dispatch: ${pass.pass_number}`,
          message: `All approvals completed for ${pass.pass_number}. Ready for physical Security Gate verification.`,
          module: 'security_gate',
          recordId: d.record_id,
        });
      } else {
        const nextStep = pendingSteps[1];
        nextStepRole = String(nextStep.approver_role_name);
        db.prepare(
          `UPDATE outward_gate_passes
           SET approval_status = 'In Review', current_approval_step = ?, updated_at = ?
           WHERE id = ?`
        ).run(Number(nextStep.step_sequence), now, d.record_id);

        createNotification({
          recipientRole: nextStepRole,
          type: 'Approval Alert',
          title: `Next Approval Level: ${pass.pass_number}`,
          message: `Step ${nextStep.step_sequence} (${nextStepRole}) pending for ${pass.pass_number}.`,
          module: 'approvals',
          recordId: d.record_id,
        });
      }
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: `OUTWARD_${d.decision.toUpperCase().replace(' ', '_')}`,
      module: 'Approval Management',
      recordId: d.record_id,
      newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Approval update failed.' });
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
    estimated_value: Number(it.estimated_value || 0),
  }));

  if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
    await enqueueEmailEvent({
      eventKey: d.decision === 'Rejected' ? 'outward_rejected' : 'outward_sent_back',
      eventTitle: `Outward Gate Pass ${d.decision}`,
      relatedModule: 'outward_gate_passes',
      relatedId: d.record_id,
      passNumber: String(pass.pass_number),
      departmentId: String(pass.requesting_department_id),
      departmentName: deptRow?.name || 'Department',
      requesterId: String(pass.requested_by),
      vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
      destinationName: String(pass.destination_name || ''),
      statusText: `${d.decision} at Step ${currentStep.step_sequence} (${currentStep.approver_role_name})`,
      summaryMessage: `Outward Gate Pass ${pass.pass_number} was marked as ${d.decision} by ${req.user!.employee_name}.`,
      remarksText: d.remarks,
      items: emailItems,
    });
  } else if (finalApproved) {
    await enqueueEmailEvent({
      eventKey: 'outward_approved',
      eventTitle: 'Outward Gate Pass Approved — Ready for Security Gate',
      relatedModule: 'outward_gate_passes',
      relatedId: d.record_id,
      passNumber: String(pass.pass_number),
      departmentId: String(pass.requesting_department_id),
      departmentName: deptRow?.name || 'Department',
      requesterId: String(pass.requested_by),
      vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
      destinationName: String(pass.destination_name || ''),
      statusText: 'Approved — Pending Security Gate Dispatch',
      summaryMessage: `All approval steps completed for Outward Gate Pass ${pass.pass_number}. Proceed to Security Gate for physical verification.`,
      remarksText: d.remarks,
      items: emailItems,
    });
    if (hasNonReturnable) {
      await enqueueEmailEvent({
        eventKey: 'non_returnable_approved',
        eventTitle: 'Non-Returnable Movement / Disposal Approved',
        relatedModule: 'outward_gate_passes',
        relatedId: d.record_id,
        passNumber: String(pass.pass_number),
        departmentId: String(pass.requesting_department_id),
        departmentName: deptRow?.name || 'Department',
        requesterId: String(pass.requested_by),
        vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
        destinationName: String(pass.destination_name || ''),
        statusText: 'Approved for Permanent Dispatch / Disposal',
        summaryMessage: `Non-Returnable items on Gate Pass ${pass.pass_number} were approved for permanent dispatch by ${req.user!.employee_name}.`,
        remarksText: d.remarks,
        items: emailItems.filter((x) => x.classification === 'non_returnable'),
      });
    }
  } else if (nextStepRole) {
    await enqueueEmailEvent({
      eventKey: 'outward_approval_required',
      eventTitle: 'Action Required: Outward Gate Pass Approval',
      relatedModule: 'outward_gate_passes',
      relatedId: d.record_id,
      passNumber: String(pass.pass_number),
      departmentId: String(pass.requesting_department_id),
      departmentName: deptRow?.name || 'Department',
      requesterId: String(pass.requested_by),
      vendorId: pass.vendor_id ? String(pass.vendor_id) : null,
      destinationName: String(pass.destination_name || ''),
      statusText: `Awaiting ${nextStepRole}`,
      summaryMessage: `Outward Gate Pass ${pass.pass_number} awaits approval from ${nextStepRole}.`,
      stepRoleNames: [nextStepRole],
      items: emailItems,
    });
  }

  res.json({ message: `Request ${d.decision.toLowerCase()} successfully.` });
});

// ============================================================================
// REPAIR & AMC MANAGEMENT (§11)
// ============================================================================
opsRouter.get('/repairs', requirePermission('repairs', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [repairsRaw, histRes, depts, profiles, vendors, repStats] = await Promise.all([
      supaSelectAll<Record<string, unknown>>(supa, 'repair_requests', 'created_at', false),
      supa.from('repair_history').select('*').order('created_at', { ascending: false }).limit(300),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'repair_statuses', 'id, name', 60_000),
    ]);
    const histRaw = (histRes.data || []) as Array<Record<string, unknown>>;

    const assetIds = [...new Set(repairsRaw.map((r) => String(r.asset_id)).filter(Boolean))];
    const outPassIds = [...new Set(repairsRaw.map((r) => r.outward_pass_id).filter(Boolean).map(String))];
    const inPassIds = [...new Set(repairsRaw.map((r) => r.inward_pass_id).filter(Boolean).map(String))];

    const [assetsRes, outPassesRes, inPassesRes] = await Promise.all([
      assetIds.length > 0
        ? supa
            .from('assets')
            .select('id, asset_code, asset_name, serial_number, current_department_id')
            .in('id', assetIds)
        : Promise.resolve({ data: [] }),
      outPassIds.length > 0
        ? supa.from('outward_gate_passes').select('id, pass_number').in('id', outPassIds)
        : Promise.resolve({ data: [] }),
      inPassIds.length > 0
        ? supa.from('inward_gate_passes').select('id, pass_number').in('id', inPassIds)
        : Promise.resolve({ data: [] }),
    ]);

    const aM = indexBy((assetsRes.data || []) as Array<Record<string, unknown>>);
    const dM = indexBy(depts);
    const pM = indexBy(profiles);
    const vM = indexBy(vendors);
    const rsM = indexBy(repStats);
    const outM = indexBy((outPassesRes.data || []) as Array<Record<string, unknown>>);
    const inM = indexBy((inPassesRes.data || []) as Array<Record<string, unknown>>);

    const repairs = repairsRaw.map((r) => {
      const a = aM.get(String(r.asset_id));
      return {
        ...r,
        asset_code: a?.asset_code ?? null,
        asset_name: a?.asset_name ?? null,
        serial_number: a?.serial_number ?? null,
        department_name: a?.current_department_id ? dM.get(String(a.current_department_id))?.name ?? null : null,
        reported_by_name: pM.get(String(r.reported_by))?.employee_name ?? null,
        vendor_name: r.vendor_id ? vM.get(String(r.vendor_id))?.name ?? null : null,
        repair_status_name: r.repair_status_id ? rsM.get(String(r.repair_status_id))?.name ?? null : null,
        outward_pass_number: r.outward_pass_id ? outM.get(String(r.outward_pass_id))?.pass_number ?? null : null,
        inward_pass_number: r.inward_pass_id ? inM.get(String(r.inward_pass_id))?.pass_number ?? null : null,
      };
    });

    const history = histRaw.map((rh) => ({
      ...rh,
      updated_by_name: rh.updated_by ? pM.get(String(rh.updated_by))?.employee_name ?? null : null,
    }));

    res.json({ repairs, history });
    return;
  }

  const repairs = db
    .prepare(
      `SELECT r.*, a.asset_code, a.asset_name, a.serial_number,
              d.name AS department_name,
              p.employee_name AS reported_by_name,
              v.name AS vendor_name,
              rs.name AS repair_status_name,
              ogp.pass_number AS outward_pass_number,
              igp.pass_number AS inward_pass_number
       FROM repair_requests r
       JOIN assets a ON a.id = r.asset_id
       LEFT JOIN departments d ON d.id = a.current_department_id
       LEFT JOIN profiles p ON p.id = r.reported_by
       LEFT JOIN vendors v ON v.id = r.vendor_id
       LEFT JOIN repair_statuses rs ON rs.id = r.repair_status_id
       LEFT JOIN outward_gate_passes ogp ON ogp.id = r.outward_pass_id
       LEFT JOIN inward_gate_passes igp ON igp.id = r.inward_pass_id
       ORDER BY r.created_at DESC`
    )
    .all();

  const history = db
    .prepare(
      `SELECT rh.*, p.employee_name AS updated_by_name
       FROM repair_history rh
       LEFT JOIN profiles p ON p.id = rh.updated_by
       ORDER BY rh.created_at DESC`
    )
    .all();

  res.json({ repairs, history });
});

opsRouter.post('/repairs', requirePermission('repairs', 'create'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    asset_id: z.string().min(1),
    vendor_id: z.string().optional().nullable(),
    issue_description: z.string().min(3),
    quotation_number: z.string().optional().nullable(),
    estimated_cost: z.coerce.number().min(0).default(0),
    repair_status_id: z.string().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Asset and issue description are required.' });
    return;
  }
  const d = parsed.data;
  const id = crypto.randomUUID();

  const supa = getSupabaseAdmin();
  if (supa) {
    const [repairNumber, repairStatuses, assetStatuses] = await Promise.all([
      supaGenerateDocumentNumber(supa, 'REPAIR'),
      supaCachedSelect<{ id: string; code: string }>(supa, 'repair_statuses', 'id, code', 60_000),
      supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000),
    ]);
    const loggedRow = repairStatuses.find((r) => r.code === 'LOGGED');
    const urepAssetRow = assetStatuses.find((s) => s.code === 'UREP');
    const loggedStatus = d.repair_status_id || loggedRow?.id || null;

    const { error } = await supa.from('repair_requests').insert({
      id,
      repair_number: repairNumber,
      asset_id: d.asset_id,
      reported_by: req.user!.id,
      vendor_id: d.vendor_id || null,
      issue_description: d.issue_description,
      quotation_number: d.quotation_number || null,
      estimated_cost: d.estimated_cost,
      repair_status_id: loggedStatus,
      approval_status: 'Pending Approval',
    });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    await Promise.all([
      supa.from('repair_history').insert({
        id: crypto.randomUUID(),
        repair_request_id: id,
        status_name: 'Logged',
        notes: d.issue_description,
        updated_by: req.user!.id,
      }),
      urepAssetRow?.id
        ? supa
            .from('assets')
            .update({ status_id: urepAssetRow.id, updated_at: nowIsoIst() })
            .eq('id', d.asset_id)
        : Promise.resolve(null),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'REPAIR_REQUEST_CREATED',
        module: 'Repair Management',
        recordId: id,
        newValue: { repair_number: repairNumber, asset_id: d.asset_id, estimated_cost: d.estimated_cost },
        ipAddress: req.ip,
      }),
    ]);

    invalidateDashboardCache();
    res.status(201).json({ id, repair_number: repairNumber });
    return;
  }

  const repairNumber = generateDocumentNumber('REPAIR');
  const loggedStatus =
    d.repair_status_id ||
    (db.prepare("SELECT id FROM repair_statuses WHERE code='LOGGED'").get() as { id: string } | undefined)?.id ||
    null;

  const underRepairAssetStatus = db.prepare("SELECT id FROM asset_statuses WHERE code='UREP'").get() as
    | { id: string }
    | undefined;

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO repair_requests (
        id, repair_number, asset_id, reported_by, vendor_id, issue_description,
        quotation_number, estimated_cost, repair_status_id, approval_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval')`
    ).run(
      id,
      repairNumber,
      d.asset_id,
      req.user!.id,
      d.vendor_id || null,
      d.issue_description,
      d.quotation_number || null,
      d.estimated_cost,
      loggedStatus
    );

    db.prepare(
      'INSERT INTO repair_history (id, repair_request_id, status_name, notes, updated_by) VALUES (?, ?, ?, ?, ?)'
    ).run(crypto.randomUUID(), id, 'Logged', d.issue_description, req.user!.id);

    if (underRepairAssetStatus) {
      db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?').run(
        underRepairAssetStatus.id,
        nowIsoIst(),
        d.asset_id
      );
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'REPAIR_REQUEST_CREATED',
      module: 'Repair Management',
      recordId: id,
      newValue: { repair_number: repairNumber, asset_id: d.asset_id, estimated_cost: d.estimated_cost },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to log repair.' });
    return;
  }

  res.status(201).json({ id, repair_number: repairNumber });
});

opsRouter.patch('/repairs/:id', requirePermission('repairs', 'edit'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const body = req.body as Record<string, unknown>;

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: existing } = await supa.from('repair_requests').select('*').eq('id', id).maybeSingle();
    if (!existing) {
      res.status(404).json({ error: 'Repair request not found.' });
      return;
    }

    if (body.approval_status === 'Approved' && String(existing.reported_by) === req.user!.id) {
      res.status(403).json({ error: 'Self-approval of your own repair request is not permitted.' });
      return;
    }

    const nextStatusId = body.repair_status_id ? String(body.repair_status_id) : existing.repair_status_id;
    const [repairStatuses, assetStatuses] = await Promise.all([
      supaCachedSelect<{ id: string; code: string; name: string }>(supa, 'repair_statuses', 'id, code, name', 60_000),
      supaCachedSelect<{ id: string; code: string }>(supa, 'asset_statuses', 'id, code', 60_000),
    ]);
    const statusRow = nextStatusId ? repairStatuses.find((r) => String(r.id) === String(nextStatusId)) : null;

    const isCompleted = statusRow?.code === 'COMPLETED' || statusRow?.code === 'CLOSED';
    const patch: Record<string, unknown> = { updated_at: nowIsoIst() };
    if (body.vendor_id !== undefined) patch.vendor_id = body.vendor_id || null;
    if (body.quotation_number !== undefined) patch.quotation_number = body.quotation_number || null;
    if (body.estimated_cost !== undefined) patch.estimated_cost = Number(body.estimated_cost);
    if (body.actual_cost !== undefined) patch.actual_cost = Number(body.actual_cost);
    if (body.repair_status_id !== undefined) patch.repair_status_id = body.repair_status_id || null;
    if (body.outward_pass_id !== undefined) patch.outward_pass_id = body.outward_pass_id || null;
    if (body.inward_pass_id !== undefined) patch.inward_pass_id = body.inward_pass_id || null;
    if (body.approval_status !== undefined) {
      patch.approval_status = body.approval_status;
      if (body.approval_status === 'Approved') patch.approved_by = req.user!.id;
    }
    if (isCompleted) patch.completed_at = nowIsoIst();

    const { error } = await supa.from('repair_requests').update(patch).eq('id', id);
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    const activeStatus = isCompleted ? assetStatuses.find((s) => s.code === 'ACT') : null;
    await Promise.all([
      activeStatus
        ? supa
            .from('assets')
            .update({ status_id: activeStatus.id, updated_at: nowIsoIst() })
            .eq('id', existing.asset_id)
        : Promise.resolve(null),
      supa.from('repair_history').insert({
        id: crypto.randomUUID(),
        repair_request_id: id,
        status_name: statusRow?.name || String(body.approval_status || 'Updated'),
        notes: body.notes ? String(body.notes) : 'Repair record updated',
        updated_by: req.user!.id,
      }),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'REPAIR_UPDATED',
        module: 'Repair Management',
        recordId: id,
        newValue: body,
        ipAddress: req.ip,
      }),
    ]);

    invalidateDashboardCache();
    res.json({ message: 'Repair record updated.' });
    return;
  }

  const existing = db.prepare('SELECT * FROM repair_requests WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Repair request not found.' });
    return;
  }

  if (body.approval_status === 'Approved' && String(existing.reported_by) === req.user!.id) {
    res.status(403).json({ error: 'Self-approval of your own repair request is not permitted.' });
    return;
  }

  const nextStatusId = body.repair_status_id ? String(body.repair_status_id) : toSqlVal(existing.repair_status_id);
  const statusRow = nextStatusId
    ? (db.prepare('SELECT code, name FROM repair_statuses WHERE id = ?').get(nextStatusId) as
        | { code: string; name: string }
        | undefined)
    : undefined;

  const isCompleted = statusRow?.code === 'COMPLETED' || statusRow?.code === 'CLOSED';

  db.prepare(
    `UPDATE repair_requests SET
      vendor_id = COALESCE(?, vendor_id),
      quotation_number = COALESCE(?, quotation_number),
      estimated_cost = COALESCE(?, estimated_cost),
      actual_cost = COALESCE(?, actual_cost),
      repair_status_id = COALESCE(?, repair_status_id),
      outward_pass_id = COALESCE(?, outward_pass_id),
      inward_pass_id = COALESCE(?, inward_pass_id),
      approval_status = COALESCE(?, approval_status),
      approved_by = CASE WHEN ? = 'Approved' THEN ? ELSE approved_by END,
      completed_at = CASE WHEN ? = 1 THEN ? ELSE completed_at END,
      updated_at = ?
     WHERE id = ?`
  ).run(
    toSqlVal(body.vendor_id),
    toSqlVal(body.quotation_number),
    body.estimated_cost !== undefined ? Number(body.estimated_cost) : null,
    body.actual_cost !== undefined ? Number(body.actual_cost) : null,
    toSqlVal(body.repair_status_id),
    toSqlVal(body.outward_pass_id),
    toSqlVal(body.inward_pass_id),
    toSqlVal(body.approval_status),
    toSqlVal(body.approval_status),
    req.user!.id,
    isCompleted ? 1 : 0,
    nowIsoIst(),
    nowIsoIst(),
    id
  );

  if (isCompleted) {
    const activeStatus = db.prepare("SELECT id FROM asset_statuses WHERE code='ACT'").get() as
      | { id: string }
      | undefined;
    if (activeStatus) {
      db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?').run(
        activeStatus.id,
        nowIsoIst(),
        String(existing.asset_id)
      );
    }
  }

  db.prepare(
    'INSERT INTO repair_history (id, repair_request_id, status_name, notes, updated_by) VALUES (?, ?, ?, ?, ?)'
  ).run(
    crypto.randomUUID(),
    id,
    statusRow?.name || String(body.approval_status || 'Updated'),
    body.notes ? String(body.notes) : 'Repair record updated',
    req.user!.id
  );

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'REPAIR_UPDATED',
    module: 'Repair Management',
    recordId: id,
    newValue: body,
    ipAddress: req.ip,
  });

  res.json({ message: 'Repair record updated.' });
});

// ============================================================================
// ASSET TRANSFERS (§12)
// ============================================================================
opsRouter.get('/transfers', requirePermission('transfers', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [transfersRaw, depts, locs, reasons, profiles] = await Promise.all([
      supaSelectAll<Record<string, unknown>>(supa, 'asset_transfers', 'created_at', false),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'transfer_reasons', 'id, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
    ]);

    const transferIds = transfersRaw.map((t) => String(t.id));
    const tItemsRes =
      transferIds.length > 0
        ? await supa
            .from('asset_transfer_items')
            .select('transfer_id, asset_id')
            .in('transfer_id', transferIds)
        : { data: [] };
    const tItems = (tItemsRes.data || []) as Array<Record<string, unknown>>;

    const assetIds = [...new Set(tItems.map((ti) => String(ti.asset_id)).filter(Boolean))];
    const assetsRes =
      assetIds.length > 0
        ? await supa.from('assets').select('id, asset_code, asset_name').in('id', assetIds)
        : { data: [] };

    const aM = indexBy((assetsRes.data || []) as Array<Record<string, unknown>>);
    const dM = indexBy(depts);
    const lM = indexBy(locs);
    const rM = indexBy(reasons);
    const pM = indexBy(profiles);

    const itemsByTransfer = new Map<string, Array<Record<string, unknown>>>();
    for (const ti of tItems) {
      const tid = String(ti.transfer_id);
      const list = itemsByTransfer.get(tid) || [];
      list.push(ti);
      itemsByTransfer.set(tid, list);
    }

    const transfers = transfersRaw.map((t) => {
      const items = itemsByTransfer.get(String(t.id)) || [];
      const summary = items
        .map((ti) => {
          const a = aM.get(String(ti.asset_id));
          return a ? `${a.asset_code} - ${a.asset_name}` : '';
        })
        .filter(Boolean)
        .join('; ');

      return {
        ...t,
        from_department_name: dM.get(String(t.from_department_id))?.name ?? null,
        to_department_name: dM.get(String(t.to_department_id))?.name ?? null,
        from_location_name: t.from_location_id ? lM.get(String(t.from_location_id))?.name ?? null : null,
        to_location_name: t.to_location_id ? lM.get(String(t.to_location_id))?.name ?? null : null,
        transfer_reason_name: rM.get(String(t.transfer_reason_id))?.name ?? null,
        requested_by_name: pM.get(String(t.requested_by))?.employee_name ?? null,
        approved_by_name: t.approved_by ? pM.get(String(t.approved_by))?.employee_name ?? null : null,
        received_by_name: t.received_by ? pM.get(String(t.received_by))?.employee_name ?? null : null,
        asset_summary: summary,
      };
    });

    res.json({ transfers });
    return;
  }

  const transfers = db
    .prepare(
      `SELECT t.*,
              fd.name AS from_department_name,
              td.name AS to_department_name,
              fl.name AS from_location_name,
              tl.name AS to_location_name,
              tr.name AS transfer_reason_name,
              rp.employee_name AS requested_by_name,
              ap.employee_name AS approved_by_name,
              rcp.employee_name AS received_by_name,
              GROUP_CONCAT(a.asset_code || ' - ' || a.asset_name, '; ') AS asset_summary
       FROM asset_transfers t
       LEFT JOIN departments fd ON fd.id = t.from_department_id
       LEFT JOIN departments td ON td.id = t.to_department_id
       LEFT JOIN locations fl ON fl.id = t.from_location_id
       LEFT JOIN locations tl ON tl.id = t.to_location_id
       LEFT JOIN transfer_reasons tr ON tr.id = t.transfer_reason_id
       LEFT JOIN profiles rp ON rp.id = t.requested_by
       LEFT JOIN profiles ap ON ap.id = t.approved_by
       LEFT JOIN profiles rcp ON rcp.id = t.received_by
       LEFT JOIN asset_transfer_items ti ON ti.transfer_id = t.id
       LEFT JOIN assets a ON a.id = ti.asset_id
       GROUP BY t.id
       ORDER BY t.created_at DESC`
    )
    .all();
  res.json({ transfers });
});

opsRouter.post('/transfers', requirePermission('transfers', 'create'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    asset_ids: z.array(z.string().min(1)).min(1),
    to_department_id: z.string().min(1),
    to_location_id: z.string().optional().nullable(),
    transfer_reason_id: z.string().min(1),
    remarks: z.string().optional().nullable(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select at least one asset, destination department, and transfer reason.' });
    return;
  }
  const d = parsed.data;
  const transferId = crypto.randomUUID();

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: firstAsset } = await supa
      .from('assets')
      .select('current_department_id, current_location_id')
      .eq('id', d.asset_ids[0])
      .maybeSingle();
    if (!firstAsset) {
      res.status(404).json({ error: 'Selected asset not found.' });
      return;
    }

    const transferNumber = await supaGenerateDocumentNumber(supa, 'TRANSFER');
    const { error } = await supa.from('asset_transfers').insert({
      id: transferId,
      transfer_number: transferNumber,
      from_department_id: firstAsset.current_department_id,
      to_department_id: d.to_department_id,
      from_location_id: firstAsset.current_location_id,
      to_location_id: d.to_location_id || null,
      transfer_reason_id: d.transfer_reason_id,
      requested_by: req.user!.id,
      transfer_date: todayDateIst(),
      status: 'Pending Approval',
      remarks: d.remarks || null,
    });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }

    await Promise.all([
      supa.from('asset_transfer_items').insert(
        d.asset_ids.map((aid) => ({
          id: crypto.randomUUID(),
          transfer_id: transferId,
          asset_id: aid,
        }))
      ),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'TRANSFER_REQUESTED',
        module: 'Asset Transfer',
        recordId: transferId,
        newValue: { transfer_number: transferNumber, asset_ids: d.asset_ids, to_department_id: d.to_department_id },
        ipAddress: req.ip,
      }),
    ]);

    invalidateDashboardCache();
    res.status(201).json({ id: transferId, transfer_number: transferNumber });
    return;
  }

  const firstAsset = db
    .prepare('SELECT current_department_id, current_location_id FROM assets WHERE id = ?')
    .get(d.asset_ids[0]) as { current_department_id: string; current_location_id: string | null } | undefined;
  if (!firstAsset) {
    res.status(404).json({ error: 'Selected asset not found.' });
    return;
  }

  const transferNumber = generateDocumentNumber('TRANSFER');

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO asset_transfers (
        id, transfer_number, from_department_id, to_department_id, from_location_id, to_location_id,
        transfer_reason_id, requested_by, transfer_date, status, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval', ?)`
    ).run(
      transferId,
      transferNumber,
      firstAsset.current_department_id,
      d.to_department_id,
      firstAsset.current_location_id,
      d.to_location_id || null,
      d.transfer_reason_id,
      req.user!.id,
      todayDateIst(),
      d.remarks || null
    );

    const itemIns = db.prepare('INSERT INTO asset_transfer_items (id, transfer_id, asset_id) VALUES (?, ?, ?)');
    for (const aid of d.asset_ids) {
      itemIns.run(crypto.randomUUID(), transferId, aid);
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'TRANSFER_REQUESTED',
      module: 'Asset Transfer',
      recordId: transferId,
      newValue: { transfer_number: transferNumber, asset_ids: d.asset_ids, to_department_id: d.to_department_id },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Transfer creation failed.' });
    return;
  }

  res.status(201).json({ id: transferId, transfer_number: transferNumber });
});

opsRouter.post('/transfers/:id/approve', requirePermission('transfers', 'approve'), async (req: AuthenticatedRequest, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: transfer } = await supa.from('asset_transfers').select('*').eq('id', req.params.id).maybeSingle();
    if (!transfer) {
      res.status(404).json({ error: 'Transfer not found.' });
      return;
    }
    if (String(transfer.requested_by) === req.user!.id) {
      res.status(403).json({ error: 'Self-approval of your own transfer request is not allowed.' });
      return;
    }

    await Promise.all([
      supa
        .from('asset_transfers')
        .update({
          status: 'Approved - Pending Handover',
          approved_by: req.user!.id,
          handed_over_by: req.user!.id,
        })
        .eq('id', req.params.id),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'TRANSFER_APPROVED',
        module: 'Asset Transfer',
        recordId: req.params.id,
        ipAddress: req.ip,
      }),
    ]);
    invalidateDashboardCache();
    res.json({ message: 'Transfer approved. Asset location updates upon receiving acknowledgement.' });
    return;
  }

  const transfer = db.prepare('SELECT * FROM asset_transfers WHERE id = ?').get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!transfer) {
    res.status(404).json({ error: 'Transfer not found.' });
    return;
  }
  if (String(transfer.requested_by) === req.user!.id) {
    res.status(403).json({ error: 'Self-approval of your own transfer request is not allowed.' });
    return;
  }
  db.prepare(
    "UPDATE asset_transfers SET status = 'Approved - Pending Handover', approved_by = ?, handed_over_by = ? WHERE id = ?"
  ).run(req.user!.id, req.user!.id, req.params.id);

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'TRANSFER_APPROVED',
    module: 'Asset Transfer',
    recordId: req.params.id,
    ipAddress: req.ip,
  });
  res.json({ message: 'Transfer approved. Asset location updates upon receiving acknowledgement.' });
});

opsRouter.post('/transfers/:id/acknowledge', requirePermission('transfers', 'view'), async (req: AuthenticatedRequest, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: transfer } = await supa.from('asset_transfers').select('*').eq('id', req.params.id).maybeSingle();
    if (!transfer) {
      res.status(404).json({ error: 'Transfer not found.' });
      return;
    }
    if (transfer.status !== 'Approved - Pending Handover') {
      res.status(400).json({ error: 'Transfer must be approved before acknowledgement.' });
      return;
    }

    const { data: items } = await supa
      .from('asset_transfer_items')
      .select('asset_id')
      .eq('transfer_id', req.params.id);

    const assetIds = [...new Set((items || []).map((it) => String(it.asset_id)).filter(Boolean))];
    const assetPatch: Record<string, unknown> = {
      current_department_id: String(transfer.to_department_id),
      updated_at: nowIsoIst(),
    };
    if (transfer.to_location_id) assetPatch.current_location_id = String(transfer.to_location_id);

    await Promise.all([
      supa
        .from('asset_transfers')
        .update({
          status: 'Completed & Acknowledged',
          acknowledged: true,
          acknowledged_at: nowIsoIst(),
          received_by: req.user!.id,
        })
        .eq('id', req.params.id),
      assetIds.length > 0 ? supa.from('assets').update(assetPatch).in('id', assetIds) : Promise.resolve(null),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'TRANSFER_ACKNOWLEDGED',
        module: 'Asset Transfer',
        recordId: req.params.id,
        newValue: { to_department_id: transfer.to_department_id, asset_count: assetIds.length },
        ipAddress: req.ip,
      }),
    ]);

    invalidateDashboardCache();
    res.json({ message: 'Transfer acknowledged and asset locations updated.' });
    return;
  }

  const transfer = db.prepare('SELECT * FROM asset_transfers WHERE id = ?').get(req.params.id) as
    | Record<string, unknown>
    | undefined;
  if (!transfer) {
    res.status(404).json({ error: 'Transfer not found.' });
    return;
  }
  if (transfer.status !== 'Approved - Pending Handover') {
    res.status(400).json({ error: 'Transfer must be approved before acknowledgement.' });
    return;
  }

  const items = db
    .prepare('SELECT asset_id FROM asset_transfer_items WHERE transfer_id = ?')
    .all(req.params.id) as Array<{ asset_id: string }>;

  db.exec('BEGIN');
  try {
    db.prepare(
      "UPDATE asset_transfers SET status = 'Completed & Acknowledged', acknowledged = 1, acknowledged_at = ?, received_by = ? WHERE id = ?"
    ).run(nowIsoIst(), req.user!.id, req.params.id);

    for (const it of items) {
      db.prepare(
        'UPDATE assets SET current_department_id = ?, current_location_id = COALESCE(?, current_location_id), updated_at = ? WHERE id = ?'
      ).run(
        String(transfer.to_department_id),
        transfer.to_location_id ? String(transfer.to_location_id) : null,
        nowIsoIst(),
        it.asset_id
      );
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'TRANSFER_ACKNOWLEDGED',
      module: 'Asset Transfer',
      recordId: req.params.id,
      newValue: { to_department_id: transfer.to_department_id, asset_count: items.length },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Acknowledgement failed.' });
    return;
  }

  res.json({ message: 'Transfer acknowledged and asset locations updated.' });
});

// ============================================================================
// MANAGEMENT DASHBOARD (§14)
// ============================================================================
opsRouter.get('/dashboard/summary', requirePermission('dashboard', 'view'), async (_req, res) => {
  const today = todayDateIst();
  const monthStart = today.slice(0, 7) + '-01';

  const supa = getSupabaseAdmin();
  if (supa) {
    const cachedSummary = getCachedDashboardSummary<Record<string, unknown>>();
    if (cachedSummary) {
      res.json(cachedSummary);
      return;
    }

    const [
      { data: assetsRows },
      assetTypes,
      assetStatuses,
      depts,
      cats,
      { data: outPassesRows },
      { data: outItemsRows },
      { data: inPassesRows },
      { data: inItemsRows },
      vendors,
      { data: repairsRows },
      repStatuses,
    ] = await Promise.all([
      supa.from('assets').select('asset_type_id, status_id, current_department_id, category_id, purchase_cost'),
      supaCachedSelect<Record<string, unknown>>(supa, 'asset_types', 'id, code', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'asset_statuses', 'id, code', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name, is_active', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name, is_active', 60_000),
      supa.from('outward_gate_passes').select('id, approval_status, expected_return_date, outward_date, vendor_id, destination_name'),
      supa.from('outward_gate_pass_items').select('outward_pass_id, quantity_outward, quantity_returned, movement_classification, expected_return_date, vendor_id, destination_name'),
      supa.from('inward_gate_passes').select('id, inward_date'),
      supa.from('inward_gate_pass_items').select('inward_pass_id, quantity_accepted'),
      supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
      supa.from('repair_requests').select('repair_status_id, estimated_cost, actual_cost'),
      supaCachedSelect<Record<string, unknown>>(supa, 'repair_statuses', 'id, name', 60_000),
    ]);

    const assets = (assetsRows || []) as Array<Record<string, unknown>>;
    const outPasses = (outPassesRows || []) as Array<Record<string, unknown>>;
    const outItems = (outItemsRows || []) as Array<Record<string, unknown>>;
    const inPasses = (inPassesRows || []) as Array<Record<string, unknown>>;
    const inItems = (inItemsRows || []) as Array<Record<string, unknown>>;
    const repairs = (repairsRows || []) as Array<Record<string, unknown>>;

    const typeCodeById = new Map(assetTypes.map((t) => [String(t.id), String(t.code)]));
    const statCodeById = new Map(assetStatuses.map((s) => [String(s.id), String(s.code)]));
    const passById = indexBy(outPasses);
    const inPassById = indexBy(inPasses);
    const vendorById = indexBy(vendors);

    const totalAssets = assets.length;
    const fixedAssets = assets.filter((a) => typeCodeById.get(String(a.asset_type_id)) === 'FIXED').length;
    const tangibleAssets = assets.filter((a) => typeCodeById.get(String(a.asset_type_id)) === 'TANGIBLE').length;
    const intangibleAssets = assets.filter((a) => typeCodeById.get(String(a.asset_type_id)) === 'INTANGIBLE').length;

    const totalInward = inItems.reduce((s, ii) => s + Number(ii.quantity_accepted || 0), 0);

    const dispatchedReturnableItems = outItems.filter((oi) => {
      const p = passById.get(String(oi.outward_pass_id));
      return p?.approval_status === 'Approved & Dispatched' && String(oi.movement_classification || 'returnable') !== 'non_returnable';
    });
    const dispatchedNonReturnableItems = outItems.filter((oi) => {
      const p = passById.get(String(oi.outward_pass_id));
      return p?.approval_status === 'Approved & Dispatched' && String(oi.movement_classification || 'returnable') === 'non_returnable';
    });

    const totalOutward = dispatchedReturnableItems.reduce((s, oi) => s + Number(oi.quantity_outward || 0), 0);
    const totalNonReturnableOutward = dispatchedNonReturnableItems.reduce((s, oi) => s + Number(oi.quantity_outward || 0), 0);
    const pendingReturnQty = dispatchedReturnableItems.reduce(
      (s, oi) => s + Math.max(0, Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0)),
      0
    );
    const overdueReturnQty = dispatchedReturnableItems.reduce((s, oi) => {
      const p = passById.get(String(oi.outward_pass_id));
      const expDate = oi.expected_return_date ? String(oi.expected_return_date) : p?.expected_return_date ? String(p.expected_return_date) : '';
      const pend = Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0);
      if (expDate && expDate < today && pend > 0) {
        return s + pend;
      }
      return s;
    }, 0);

    const assetsOutside = assets.filter((a) => statCodeById.get(String(a.status_id)) === 'OUT').length;
    const assetsUnderRepair = assets.filter((a) => statCodeById.get(String(a.status_id)) === 'UREP').length;
    const pendingApprovals = outPasses.filter(
      (p) => p.approval_status === 'Pending Approval' || p.approval_status === 'In Review'
    ).length;
    const monthlyMovements =
      outPasses.filter((p) => String(p.outward_date || '') >= monthStart).length +
      inPasses.filter((p) => String(p.inward_date || '') >= monthStart).length;
    const totalRepairExpenses = repairs.reduce(
      (s, r) => s + (Number(r.actual_cost || 0) > 0 ? Number(r.actual_cost) : Number(r.estimated_cost || 0)),
      0
    );

    const deptCountMap = new Map<string, { assets: number; value: number }>();
    const catCountMap = new Map<string, number>();
    for (const a of assets) {
      const dId = String(a.current_department_id || '');
      if (dId) {
        const cur = deptCountMap.get(dId) || { assets: 0, value: 0 };
        cur.assets += 1;
        cur.value += Number(a.purchase_cost || 0);
        deptCountMap.set(dId, cur);
      }
      const cId = String(a.category_id || '');
      if (cId) catCountMap.set(cId, (catCountMap.get(cId) || 0) + 1);
    }

    const deptDistribution = depts
      .filter((d) => d.is_active !== false)
      .map((d) => {
        const agg = deptCountMap.get(String(d.id)) || { assets: 0, value: 0 };
        return {
          name: d.name,
          assets: agg.assets,
          value: agg.value,
        };
      })
      .sort((a, b) => b.assets - a.assets);

    const categoryDistribution = cats
      .filter((c) => c.is_active !== false)
      .map((c) => ({
        name: c.name,
        count: catCountMap.get(String(c.id)) || 0,
      }))
      .filter((c) => c.count > 0)
      .sort((a, b) => b.count - a.count);

    const vOutMap = new Map<string, number>();
    for (const oi of dispatchedReturnableItems) {
      const p = passById.get(String(oi.outward_pass_id));
      const vId = oi.vendor_id || p?.vendor_id;
      const vName = vId
        ? String(vendorById.get(String(vId))?.name || oi.destination_name || p?.destination_name || 'Vendor')
        : String(oi.destination_name || p?.destination_name || 'Vendor');
      const pend = Math.max(0, Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0));
      vOutMap.set(vName, (vOutMap.get(vName) || 0) + pend);
    }
    const vendorOutstanding = Array.from(vOutMap.entries())
      .filter(([, q]) => q > 0)
      .map(([name, pending_qty]) => ({ name, pending_qty }));

    const repCountByStatus = new Map<string, number>();
    for (const r of repairs) {
      const rsid = String(r.repair_status_id || '');
      if (rsid) repCountByStatus.set(rsid, (repCountByStatus.get(rsid) || 0) + 1);
    }
    const repairStatusChart = repStatuses
      .map((rs) => ({
        name: rs.name,
        count: repCountByStatus.get(String(rs.id)) || 0,
      }))
      .filter((rs) => rs.count > 0);

    const mOutMap = new Map<string, number>();
    for (const oi of outItems) {
      if (String(oi.movement_classification || 'returnable') === 'non_returnable') continue;
      const p = passById.get(String(oi.outward_pass_id));
      if (!p?.outward_date) continue;
      const m = String(p.outward_date).slice(0, 7);
      mOutMap.set(m, (mOutMap.get(m) || 0) + Number(oi.quantity_outward || 0));
    }
    const mInMap = new Map<string, number>();
    for (const ii of inItems) {
      const p = inPassById.get(String(ii.inward_pass_id));
      if (!p?.inward_date) continue;
      const m = String(p.inward_date).slice(0, 7);
      mInMap.set(m, (mInMap.get(m) || 0) + Number(ii.quantity_accepted || 0));
    }
    const monthSet = new Set([...mOutMap.keys(), ...mInMap.keys()]);
    const monthlyMovementChart = Array.from(monthSet)
      .sort()
      .map((m) => ({
        month: m,
        outward: mOutMap.get(m) || 0,
        inward: mInMap.get(m) || 0,
      }));

    const payload = {
      kpis: {
        totalAssets,
        fixedAssets,
        tangibleAssets,
        intangibleAssets,
        totalInward,
        totalOutward,
        totalNonReturnableOutward,
        assetsOutside,
        pendingReturnQty,
        overdueReturnQty,
        assetsUnderRepair,
        pendingApprovals,
        monthlyMovements,
        totalRepairExpenses,
      },
      charts: {
        monthlyMovementChart,
        deptDistribution,
        categoryDistribution,
        vendorOutstanding,
        repairStatusChart,
      },
    };
    setCachedDashboardSummary(payload, 15_000);
    res.json(payload);
    return;
  }

  const totalAssets = (db.prepare('SELECT COUNT(*) as c FROM assets').get() as { c: number }).c;
  const fixedAssets = (
    db
      .prepare("SELECT COUNT(*) as c FROM assets a JOIN asset_types t ON t.id=a.asset_type_id WHERE t.code='FIXED'")
      .get() as { c: number }
  ).c;
  const tangibleAssets = (
    db
      .prepare("SELECT COUNT(*) as c FROM assets a JOIN asset_types t ON t.id=a.asset_type_id WHERE t.code='TANGIBLE'")
      .get() as { c: number }
  ).c;
  const intangibleAssets = (
    db
      .prepare("SELECT COUNT(*) as c FROM assets a JOIN asset_types t ON t.id=a.asset_type_id WHERE t.code='INTANGIBLE'")
      .get() as { c: number }
  ).c;

  const totalInward = (db.prepare('SELECT COALESCE(SUM(quantity_accepted), 0) as c FROM inward_gate_pass_items').get() as { c: number }).c;
  const totalOutward = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity_outward), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched' AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable'"
      )
      .get() as { c: number }
  ).c;
  const totalNonReturnableOutward = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity_outward), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched' AND oi.movement_classification = 'non_returnable'"
      )
      .get() as { c: number }
  ).c;

  const pendingReturnQty = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched' AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable'"
      )
      .get() as { c: number }
  ).c;

  const overdueReturnQty = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched' AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable' AND COALESCE(oi.expected_return_date, ogp.expected_return_date) IS NOT NULL AND COALESCE(oi.expected_return_date, ogp.expected_return_date) < ? AND (oi.quantity_outward - oi.quantity_returned) > 0"
      )
      .get(today) as { c: number }
  ).c;

  const assetsOutside = (
    db
      .prepare("SELECT COUNT(*) as c FROM assets a JOIN asset_statuses s ON s.id=a.status_id WHERE s.code='OUT'")
      .get() as { c: number }
  ).c;
  const assetsUnderRepair = (
    db
      .prepare("SELECT COUNT(*) as c FROM assets a JOIN asset_statuses s ON s.id=a.status_id WHERE s.code='UREP'")
      .get() as { c: number }
  ).c;
  const pendingApprovals = (
    db
      .prepare("SELECT COUNT(*) as c FROM outward_gate_passes WHERE approval_status IN ('Pending Approval', 'In Review')")
      .get() as { c: number }
  ).c;
  const monthlyMovements = (
    db
      .prepare(
        'SELECT (SELECT COUNT(*) FROM outward_gate_passes WHERE outward_date >= ?) + (SELECT COUNT(*) FROM inward_gate_passes WHERE inward_date >= ?) as c'
      )
      .get(monthStart, monthStart) as { c: number }
  ).c;
  const totalRepairExpenses = (
    db.prepare('SELECT COALESCE(SUM(CASE WHEN actual_cost > 0 THEN actual_cost ELSE estimated_cost END), 0) as c FROM repair_requests').get() as {
      c: number;
    }
  ).c;

  const deptDistribution = db
    .prepare(
      `SELECT d.name AS name, COUNT(a.id) AS assets, COALESCE(SUM(a.purchase_cost), 0) AS value
       FROM departments d
       LEFT JOIN assets a ON a.current_department_id = d.id
       WHERE d.is_active = 1
       GROUP BY d.id ORDER BY assets DESC`
    )
    .all();

  const categoryDistribution = db
    .prepare(
      `SELECT ac.name AS name, COUNT(a.id) AS count
       FROM asset_categories ac
       LEFT JOIN assets a ON a.category_id = ac.id
       WHERE ac.is_active = 1
       GROUP BY ac.id HAVING count > 0 ORDER BY count DESC`
    )
    .all();

  const vendorOutstanding = db
    .prepare(
      `SELECT COALESCE(v.name, oi.destination_name, ogp.destination_name) AS name,
              COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) AS pending_qty
       FROM outward_gate_passes ogp
       JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
       LEFT JOIN vendors v ON v.id = COALESCE(oi.vendor_id, ogp.vendor_id)
       WHERE ogp.approval_status = 'Approved & Dispatched'
         AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable'
       GROUP BY COALESCE(v.name, oi.destination_name, ogp.destination_name)
       HAVING pending_qty > 0`
    )
    .all();

  const repairStatusChart = db
    .prepare(
      `SELECT rs.name AS name, COUNT(r.id) AS count
       FROM repair_statuses rs
       LEFT JOIN repair_requests r ON r.repair_status_id = rs.id
       GROUP BY rs.id HAVING count > 0`
    )
    .all();

  const monthlyOut = db
    .prepare(
      `SELECT substr(ogp.outward_date, 1, 7) AS month, COALESCE(SUM(oi.quantity_outward), 0) AS outward
       FROM outward_gate_passes ogp
       JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
       WHERE COALESCE(oi.movement_classification, 'returnable') != 'non_returnable'
       GROUP BY substr(ogp.outward_date, 1, 7)`
    )
    .all() as Array<{ month: string; outward: number }>;

  const monthlyIn = db
    .prepare(
      `SELECT substr(igp.inward_date, 1, 7) AS month, COALESCE(SUM(ii.quantity_accepted), 0) AS inward
       FROM inward_gate_passes igp
       JOIN inward_gate_pass_items ii ON ii.inward_pass_id = igp.id
       GROUP BY substr(igp.inward_date, 1, 7)`
    )
    .all() as Array<{ month: string; inward: number }>;

  const monthSet = new Set([...monthlyOut.map((m) => m.month), ...monthlyIn.map((m) => m.month)]);
  const monthlyMovementChart = Array.from(monthSet)
    .sort()
    .map((m) => ({
      month: m,
      outward: monthlyOut.find((x) => x.month === m)?.outward || 0,
      inward: monthlyIn.find((x) => x.month === m)?.inward || 0,
    }));

  res.json({
    kpis: {
      totalAssets,
      fixedAssets,
      tangibleAssets,
      intangibleAssets,
      totalInward,
      totalOutward,
      totalNonReturnableOutward,
      assetsOutside,
      pendingReturnQty,
      overdueReturnQty,
      assetsUnderRepair,
      pendingApprovals,
      monthlyMovements,
      totalRepairExpenses,
    },
    charts: {
      monthlyMovementChart,
      deptDistribution,
      categoryDistribution,
      vendorOutstanding,
      repairStatusChart,
    },
  });
});

// ============================================================================
// NON-RETURNABLE ITEMS DEDICATED DASHBOARD
// ============================================================================
opsRouter.get('/dashboard/non-returnable', requirePermission('dashboard', 'view'), async (req, res) => {
  const {
    fromDate = '',
    toDate = '',
    departmentId = '',
    categoryId = '',
    vendorId = '',
    purpose = '',
    status = '',
    search = '',
  } = req.query as Record<string, string>;

  const monthStart = todayDateIst().slice(0, 7) + '-01';

  let rawRows: Array<{
    id: string;
    outward_pass_id: string;
    pass_number: string;
    outward_date: string;
    actual_dispatch_date: string | null;
    department_id: string;
    department_name: string;
    asset_id: string | null;
    asset_code: string | null;
    asset_name: string;
    category_id: string | null;
    category_name: string | null;
    serial_number: string | null;
    quantity_outward: number;
    actual_dispatched_quantity: number;
    unit: string;
    vendor_id: string | null;
    vendor_name: string | null;
    destination_name: string;
    purpose_name: string;
    non_returnable_reason: string | null;
    estimated_value: number;
    book_value: number;
    approval_status: string;
    lifecycle_status: string;
    requested_by_name: string | null;
    security_verified_by_name: string | null;
    has_returnable: boolean;
  }> = [];

  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: itemsRows }, { data: passesRows }, { data: assetsRows }, depts, cats, vendors, purposes, profiles] =
      await Promise.all([
        supa.from('outward_gate_pass_items').select('*').eq('movement_classification', 'non_returnable'),
        supa.from('outward_gate_passes').select('*').order('outward_date', { ascending: false }),
        supa.from('assets').select('id, asset_code, category_id'),
        supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name', 60_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'outward_purposes', 'id, name', 60_000),
        supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
      ]);

    const pM = indexBy((passesRows || []) as Array<Record<string, unknown>>);
    const aM = indexBy((assetsRows || []) as Array<Record<string, unknown>>);
    const dM = indexBy(depts);
    const cM = indexBy(cats);
    const vM = indexBy(vendors);
    const opM = indexBy(purposes);
    const profM = indexBy(profiles);

    rawRows = ((itemsRows || []) as Array<Record<string, unknown>>)
      .map((oi) => {
        const ogp = pM.get(String(oi.outward_pass_id));
        if (!ogp) return null;
        const asset = oi.asset_id ? aM.get(String(oi.asset_id)) : undefined;
        const effVendorId = oi.vendor_id ? String(oi.vendor_id) : ogp.vendor_id ? String(ogp.vendor_id) : null;
        const catId = asset?.category_id ? String(asset.category_id) : null;
        const purposeText = String(
          oi.non_returnable_purpose ||
            oi.purpose_name ||
            (oi.purpose_id ? opM.get(String(oi.purpose_id))?.name : '') ||
            (ogp.purpose_id ? opM.get(String(ogp.purpose_id))?.name : '') ||
            'Permanent External Movement'
        );
        return {
          id: String(oi.id),
          outward_pass_id: String(oi.outward_pass_id),
          pass_number: String(ogp.pass_number),
          outward_date: String(ogp.outward_date),
          actual_dispatch_date: oi.actual_dispatch_date
            ? String(oi.actual_dispatch_date)
            : ogp.actual_outward_at
              ? String(ogp.actual_outward_at)
              : null,
          department_id: String(ogp.requesting_department_id),
          department_name: String(dM.get(String(ogp.requesting_department_id))?.name || '—'),
          asset_id: oi.asset_id ? String(oi.asset_id) : null,
          asset_code: asset?.asset_code ? String(asset.asset_code) : null,
          asset_name: String(oi.asset_name),
          category_id: catId,
          category_name: catId ? String(cM.get(catId)?.name || 'Uncategorized') : 'Consumable / Unregistered',
          serial_number: oi.serial_number ? String(oi.serial_number) : null,
          quantity_outward: Number(oi.quantity_outward || 0),
          actual_dispatched_quantity: Number(oi.actual_dispatched_quantity || 0),
          unit: String(oi.unit || 'Nos'),
          vendor_id: effVendorId,
          vendor_name: effVendorId ? String(vM.get(effVendorId)?.name || '') || null : null,
          destination_name: String(oi.destination_name || ogp.destination_name || '—'),
          purpose_name: purposeText,
          non_returnable_reason: oi.non_returnable_reason ? String(oi.non_returnable_reason) : null,
          estimated_value: Number(oi.estimated_value || 0),
          book_value: Number(oi.book_value || 0),
          approval_status: String(ogp.approval_status),
          lifecycle_status: String(oi.lifecycle_status || ogp.approval_status),
          requested_by_name: profM.get(String(ogp.requested_by))?.employee_name
            ? String(profM.get(String(ogp.requested_by))?.employee_name)
            : null,
          security_verified_by_name: ogp.security_verified_by
            ? String(profM.get(String(ogp.security_verified_by))?.employee_name || '') || null
            : null,
          has_returnable: Boolean(ogp.has_returnable),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.outward_date.localeCompare(a.outward_date));
  } else {
    const dbRows = db
      .prepare(
        `SELECT oi.id, oi.outward_pass_id, ogp.pass_number, ogp.outward_date,
                COALESCE(oi.actual_dispatch_date, ogp.actual_outward_at) AS actual_dispatch_date,
                ogp.requesting_department_id AS department_id, d.name AS department_name,
                oi.asset_id, a.asset_code, oi.asset_name,
                a.category_id, COALESCE(ac.name, 'Consumable / Unregistered') AS category_name,
                oi.serial_number, oi.quantity_outward, COALESCE(oi.actual_dispatched_quantity, 0) AS actual_dispatched_quantity,
                COALESCE(oi.unit, 'Nos') AS unit,
                COALESCE(oi.vendor_id, ogp.vendor_id) AS vendor_id,
                v.name AS vendor_name,
                COALESCE(oi.destination_name, ogp.destination_name) AS destination_name,
                COALESCE(oi.non_returnable_purpose, oi.purpose_name, op_item.name, op_hdr.name, 'Permanent External Movement') AS purpose_name,
                oi.non_returnable_reason,
                COALESCE(oi.estimated_value, 0) AS estimated_value,
                COALESCE(oi.book_value, 0) AS book_value,
                ogp.approval_status,
                COALESCE(oi.lifecycle_status, ogp.approval_status) AS lifecycle_status,
                rp.employee_name AS requested_by_name,
                sp.employee_name AS security_verified_by_name,
                COALESCE(ogp.has_returnable, 0) AS has_returnable
         FROM outward_gate_pass_items oi
         JOIN outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
         LEFT JOIN assets a ON a.id = oi.asset_id
         LEFT JOIN asset_categories ac ON ac.id = a.category_id
         LEFT JOIN departments d ON d.id = ogp.requesting_department_id
         LEFT JOIN vendors v ON v.id = COALESCE(oi.vendor_id, ogp.vendor_id)
         LEFT JOIN outward_purposes op_item ON op_item.id = oi.purpose_id
         LEFT JOIN outward_purposes op_hdr ON op_hdr.id = ogp.purpose_id
         LEFT JOIN profiles rp ON rp.id = ogp.requested_by
         LEFT JOIN profiles sp ON sp.id = ogp.security_verified_by
         WHERE oi.movement_classification = 'non_returnable'
         ORDER BY ogp.outward_date DESC, ogp.created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;

    rawRows = dbRows.map((r) => ({
      id: String(r.id),
      outward_pass_id: String(r.outward_pass_id),
      pass_number: String(r.pass_number),
      outward_date: String(r.outward_date),
      actual_dispatch_date: r.actual_dispatch_date ? String(r.actual_dispatch_date) : null,
      department_id: String(r.department_id),
      department_name: String(r.department_name || '—'),
      asset_id: r.asset_id ? String(r.asset_id) : null,
      asset_code: r.asset_code ? String(r.asset_code) : null,
      asset_name: String(r.asset_name),
      category_id: r.category_id ? String(r.category_id) : null,
      category_name: String(r.category_name || 'Consumable / Unregistered'),
      serial_number: r.serial_number ? String(r.serial_number) : null,
      quantity_outward: Number(r.quantity_outward || 0),
      actual_dispatched_quantity: Number(r.actual_dispatched_quantity || 0),
      unit: String(r.unit || 'Nos'),
      vendor_id: r.vendor_id ? String(r.vendor_id) : null,
      vendor_name: r.vendor_name ? String(r.vendor_name) : null,
      destination_name: String(r.destination_name || '—'),
      purpose_name: String(r.purpose_name || 'Permanent External Movement'),
      non_returnable_reason: r.non_returnable_reason ? String(r.non_returnable_reason) : null,
      estimated_value: Number(r.estimated_value || 0),
      book_value: Number(r.book_value || 0),
      approval_status: String(r.approval_status),
      lifecycle_status: String(r.lifecycle_status || r.approval_status),
      requested_by_name: r.requested_by_name ? String(r.requested_by_name) : null,
      security_verified_by_name: r.security_verified_by_name ? String(r.security_verified_by_name) : null,
      has_returnable: Boolean(r.has_returnable),
    }));
  }

  const q = search.trim().toLowerCase();
  const filtered = rawRows.filter((row) => {
    if (fromDate && row.outward_date < fromDate) return false;
    if (toDate && row.outward_date > toDate) return false;
    if (departmentId && row.department_id !== departmentId) return false;
    if (categoryId && row.category_id !== categoryId) return false;
    if (vendorId && row.vendor_id !== vendorId) return false;
    if (purpose && !row.purpose_name.toLowerCase().includes(purpose.toLowerCase())) return false;
    if (status && row.approval_status !== status) return false;
    if (q) {
      const hay = [
        row.pass_number,
        row.asset_code,
        row.asset_name,
        row.serial_number,
        row.department_name,
        row.vendor_name,
        row.destination_name,
        row.purpose_name,
        row.non_returnable_reason,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const dispatchedRows = filtered.filter((r) => r.approval_status === 'Approved & Dispatched');
  const uniqueDispatchedPasses = new Set(dispatchedRows.map((r) => r.outward_pass_id));
  const pendingApprovalPasses = new Set(
    filtered.filter((r) => r.approval_status === 'Pending Approval' || r.approval_status === 'In Review').map((r) => r.outward_pass_id)
  );
  const approvedPendingDispatchPasses = new Set(
    filtered.filter((r) => r.approval_status === 'Approved').map((r) => r.outward_pass_id)
  );

  const totalDispatchedQty = dispatchedRows.reduce(
    (s, r) => s + (r.actual_dispatched_quantity > 0 ? r.actual_dispatched_quantity : r.quantity_outward),
    0
  );
  const totalEstimatedValue = dispatchedRows.reduce((s, r) => s + r.estimated_value, 0);
  const totalBookValue = dispatchedRows.reduce((s, r) => s + r.book_value, 0);

  const matchPurpose = (row: (typeof filtered)[number], keywords: string[]) =>
    keywords.some((k) => row.purpose_name.toLowerCase().includes(k));

  const consumablesIssuedQty = dispatchedRows
    .filter((r) => matchPurpose(r, ['consumable']))
    .reduce((s, r) => s + r.quantity_outward, 0);
  const disposedScrappedQty = dispatchedRows
    .filter((r) => matchPurpose(r, ['scrap', 'disposal', 'write-off', 'writeoff']))
    .reduce((s, r) => s + r.quantity_outward, 0);
  const donatedQty = dispatchedRows
    .filter((r) => matchPurpose(r, ['donation', 'donated']))
    .reduce((s, r) => s + r.quantity_outward, 0);
  const soldExchangedQty = dispatchedRows
    .filter((r) => matchPurpose(r, ['sale', 'sold', 'exchange', 'transfer']))
    .reduce((s, r) => s + r.quantity_outward, 0);

  const monthlyMovements = new Set(
    filtered.filter((r) => r.outward_date >= monthStart).map((r) => r.outward_pass_id)
  ).size;

  const monthlyMap = new Map<string, { items: number; qty: number; value: number }>();
  const deptMap = new Map<string, { qty: number; value: number }>();
  const purposeMap = new Map<string, { count: number; qty: number; value: number }>();
  const categoryMap = new Map<string, { count: number; qty: number }>();
  const vendorMap = new Map<string, { qty: number; value: number }>();
  const statusMap = new Map<string, number>();

  for (const r of filtered) {
    const m = r.outward_date.slice(0, 7);
    const mc = monthlyMap.get(m) || { items: 0, qty: 0, value: 0 };
    mc.items += 1;
    mc.qty += r.quantity_outward;
    mc.value += r.estimated_value;
    monthlyMap.set(m, mc);

    const dc = deptMap.get(r.department_name) || { qty: 0, value: 0 };
    dc.qty += r.quantity_outward;
    dc.value += r.estimated_value;
    deptMap.set(r.department_name, dc);

    const pc = purposeMap.get(r.purpose_name) || { count: 0, qty: 0, value: 0 };
    pc.count += 1;
    pc.qty += r.quantity_outward;
    pc.value += r.estimated_value;
    purposeMap.set(r.purpose_name, pc);

    const cName = r.category_name || 'Consumable / Unregistered';
    const cc = categoryMap.get(cName) || { count: 0, qty: 0 };
    cc.count += 1;
    cc.qty += r.quantity_outward;
    categoryMap.set(cName, cc);

    const vName = r.vendor_name || r.destination_name || 'Direct Recipient';
    const vc = vendorMap.get(vName) || { qty: 0, value: 0 };
    vc.qty += r.quantity_outward;
    vc.value += r.estimated_value;
    vendorMap.set(vName, vc);

    statusMap.set(r.approval_status, (statusMap.get(r.approval_status) || 0) + 1);
  }

  const departmentDistribution = Array.from(deptMap.entries())
    .map(([name, v]) => ({ name, qty: v.qty, value: v.value }))
    .sort((a, b) => b.qty - a.qty);
  const vendorDistribution = Array.from(vendorMap.entries())
    .map(([name, v]) => ({ name, qty: v.qty, value: v.value }))
    .sort((a, b) => b.qty - a.qty);

  res.json({
    kpis: {
      totalMovements: uniqueDispatchedPasses.size,
      totalDispatchedItems: dispatchedRows.length,
      totalDispatchedQty,
      pendingApprovalCount: pendingApprovalPasses.size,
      approvedPendingDispatchCount: approvedPendingDispatchPasses.size,
      totalEstimatedValue,
      totalBookValue,
      consumablesIssuedQty,
      disposedScrappedQty,
      donatedQty,
      soldExchangedQty,
      monthlyMovements,
      topVendor: vendorDistribution[0]?.name || '—',
      topDepartment: departmentDistribution[0]?.name || '—',
    },
    charts: {
      monthlyTrend: Array.from(monthlyMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, v]) => ({ month, ...v })),
      departmentDistribution,
      purposeBreakdown: Array.from(purposeMap.entries())
        .map(([name, v]) => ({ name, ...v }))
        .sort((a, b) => b.qty - a.qty),
      categoryBreakdown: Array.from(categoryMap.entries())
        .map(([name, v]) => ({ name, ...v }))
        .sort((a, b) => b.qty - a.qty),
      vendorDistribution: vendorDistribution.slice(0, 12),
      statusBreakdown: Array.from(statusMap.entries()).map(([name, count]) => ({ name, count })),
    },
    register: filtered,
  });
});

// ============================================================================
// COMPREHENSIVE REPORTS (26 STANDARD + 12 NON-RETURNABLE REPORTS)
// ============================================================================
opsRouter.get('/reports/:reportKey', requirePermission('reports', 'view'), async (req, res) => {
  const { reportKey } = req.params;
  const { fromDate = '', toDate = '', departmentId = '', vendorId = '', categoryId = '', status = '' } =
    req.query as Record<string, string>;

  const today = todayDateIst();
  const supa = getSupabaseAdmin();

  if (supa) {
    let rows: unknown[] = [];

    switch (reportKey) {
      case 'complete-asset-register':
      case 'department-asset-register':
      case 'category-asset-register':
      case 'damaged-assets':
      case 'lost-scrapped-assets':
      case 'amc-warranty-expiry': {
        let assetsQ = supa
          .from('assets')
          .select(
            'asset_code, asset_name, category_id, asset_type_id, current_department_id, current_location_id, vendor_id, serial_number, quantity, purchase_date, purchase_cost, warranty_end_date, amc_end_date, condition_id, status_id'
          )
          .order('asset_code', { ascending: true });
        if (departmentId) assetsQ = assetsQ.eq('current_department_id', departmentId);
        if (vendorId) assetsQ = assetsQ.eq('vendor_id', vendorId);
        if (categoryId) assetsQ = assetsQ.eq('category_id', categoryId);
        if (reportKey === 'amc-warranty-expiry') {
          assetsQ = assetsQ.or('warranty_end_date.not.is.null,amc_end_date.not.is.null');
        }

        const [assetsRes, cats, types, depts, locs, vendors, conds, stats] = await Promise.all([
          assetsQ,
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_types', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_conditions', 'id, code, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_statuses', 'id, code, name', 60_000),
        ]);
        const assets = (assetsRes.data || []) as Array<Record<string, unknown>>;
        const cM = indexBy(cats);
        const tM = indexBy(types);
        const dM = indexBy(depts);
        const lM = indexBy(locs);
        const vM = indexBy(vendors);
        const condM = indexBy(conds);
        const statM = indexBy(stats);

        rows = assets
          .filter((a) => {
            const cCode = String(condM.get(String(a.condition_id))?.code || '');
            const sCode = String(statM.get(String(a.status_id))?.code || '');
            if (reportKey === 'damaged-assets' && !['DMG', 'NFN'].includes(cCode)) return false;
            if (reportKey === 'lost-scrapped-assets' && !['LOST', 'SCR', 'DSP', 'WRITEOFF'].includes(sCode)) return false;
            return true;
          })
          .map((a) => ({
            asset_code: a.asset_code,
            asset_name: a.asset_name,
            category: cM.get(String(a.category_id))?.name ?? null,
            asset_type: tM.get(String(a.asset_type_id))?.name ?? null,
            department: dM.get(String(a.current_department_id))?.name ?? null,
            location: a.current_location_id ? lM.get(String(a.current_location_id))?.name ?? null : null,
            vendor: a.vendor_id ? vM.get(String(a.vendor_id))?.name ?? null : null,
            serial_number: a.serial_number,
            quantity: a.quantity,
            purchase_date: a.purchase_date,
            purchase_cost: a.purchase_cost,
            warranty_end_date: a.warranty_end_date,
            amc_end_date: a.amc_end_date,
            condition: condM.get(String(a.condition_id))?.name ?? null,
            status: statM.get(String(a.status_id))?.name ?? null,
          }));
        break;
      }

      case 'inward-register':
      case 'monthly-summary': {
        let inQ = supa
          .from('inward_gate_passes')
          .select('id, pass_number, inward_date, inward_type_id, vendor_id, receiving_department_id, reference_outward_pass_id, received_by, approval_status')
          .order('inward_date', { ascending: false });
        if (fromDate) inQ = inQ.gte('inward_date', fromDate);
        if (toDate) inQ = inQ.lte('inward_date', toDate);
        if (departmentId) inQ = inQ.eq('receiving_department_id', departmentId);
        if (vendorId) inQ = inQ.eq('vendor_id', vendorId);

        const [inPassRes, inTypes, vendors, depts, profiles] = await Promise.all([
          inQ,
          supaCachedSelect<Record<string, unknown>>(supa, 'inward_types', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
        ]);
        const inPasses = (inPassRes.data || []) as Array<Record<string, unknown>>;
        const inPassIds = inPasses.map((p) => String(p.id));
        const refOutIds = [...new Set(inPasses.map((p) => p.reference_outward_pass_id).filter(Boolean).map(String))];

        const [inItemsRes, outPassesRes] = await Promise.all([
          inPassIds.length > 0
            ? supa
                .from('inward_gate_pass_items')
                .select('inward_pass_id, asset_name, quantity_received, quantity_accepted, quantity_rejected, condition_on_return')
                .in('inward_pass_id', inPassIds)
            : Promise.resolve({ data: [] }),
          refOutIds.length > 0
            ? supa.from('outward_gate_passes').select('id, pass_number').in('id', refOutIds)
            : Promise.resolve({ data: [] }),
        ]);

        const inItems = (inItemsRes.data || []) as Array<Record<string, unknown>>;
        const outPasses = (outPassesRes.data || []) as Array<Record<string, unknown>>;

        const pM = indexBy(inPasses);
        const itM = indexBy(inTypes);
        const vM = indexBy(vendors);
        const dM = indexBy(depts);
        const outM = indexBy(outPasses);
        const profM = indexBy(profiles);

        rows = inItems
          .map((ii) => {
            const igp = pM.get(String(ii.inward_pass_id));
            if (!igp) return null;
            return {
              pass_number: igp.pass_number,
              inward_date: igp.inward_date,
              inward_type: itM.get(String(igp.inward_type_id))?.name ?? null,
              vendor: igp.vendor_id ? vM.get(String(igp.vendor_id))?.name ?? null : null,
              department: dM.get(String(igp.receiving_department_id))?.name ?? null,
              ref_outward_pass: igp.reference_outward_pass_id
                ? outM.get(String(igp.reference_outward_pass_id))?.pass_number ?? null
                : null,
              asset_name: ii.asset_name,
              quantity_received: ii.quantity_received,
              quantity_accepted: ii.quantity_accepted,
              quantity_rejected: ii.quantity_rejected,
              condition_on_return: ii.condition_on_return,
              approval_status: igp.approval_status,
              received_by: profM.get(String(igp.received_by))?.employee_name ?? null,
            };
          })
          .filter(Boolean);
        break;
      }

      case 'outward-register':
      case 'pending-return':
      case 'partial-return':
      case 'overdue-assets':
      case 'vendor-outstanding':
      case 'security-gate-movement':
      case 'approval-pending':
      case 'rejected-transactions': {
        let outQ = supa
          .from('outward_gate_passes')
          .select(
            'id, pass_number, outward_date, expected_return_date, requesting_department_id, vendor_id, destination_name, purpose_id, approval_status, return_status, vehicle_number, security_verified_by, security_verified_at'
          )
          .order('outward_date', { ascending: false });
        if (fromDate) outQ = outQ.gte('outward_date', fromDate);
        if (toDate) outQ = outQ.lte('outward_date', toDate);
        if (departmentId) outQ = outQ.eq('requesting_department_id', departmentId);
        if (vendorId) outQ = outQ.eq('vendor_id', vendorId);
        if (status) outQ = outQ.eq('return_status', status);
        if (reportKey === 'pending-return' || reportKey === 'vendor-outstanding' || reportKey === 'overdue-assets') {
          outQ = outQ.eq('approval_status', 'Approved & Dispatched');
        } else if (reportKey === 'security-gate-movement') {
          outQ = outQ.not('security_verified_at', 'is', null);
        } else if (reportKey === 'approval-pending') {
          outQ = outQ.in('approval_status', ['Pending Approval', 'In Review']);
        } else if (reportKey === 'rejected-transactions') {
          outQ = outQ.eq('approval_status', 'Rejected');
        }

        const [outPassRes, depts, vendors, purposes, profiles] = await Promise.all([
          outQ,
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'outward_purposes', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
        ]);
        const outPasses = (outPassRes.data || []) as Array<Record<string, unknown>>;
        const outPassIds = outPasses.map((p) => String(p.id));
        const outItemsRes =
          outPassIds.length > 0
            ? await supa
                .from('outward_gate_pass_items')
                .select(
                  'outward_pass_id, asset_name, serial_number, quantity_outward, quantity_returned, movement_classification, expected_return_date, vendor_id, destination_name, purpose_name'
                )
                .in('outward_pass_id', outPassIds)
            : { data: [] };
        const outItems = (outItemsRes.data || []) as Array<Record<string, unknown>>;

        const pM = indexBy(outPasses);
        const dM = indexBy(depts);
        const vM = indexBy(vendors);
        const opM = indexBy(purposes);
        const profM = indexBy(profiles);

        const isReturnOnlyReport = ['pending-return', 'partial-return', 'overdue-assets', 'vendor-outstanding'].includes(reportKey);

        rows = outItems
          .map((oi) => {
            const ogp = pM.get(String(oi.outward_pass_id));
            if (!ogp) return null;

            const isNonReturnable = String(oi.movement_classification || 'returnable') === 'non_returnable';
            if (isReturnOnlyReport && isNonReturnable) return null;

            const qOut = Number(oi.quantity_outward || 0);
            const qRet = isNonReturnable ? 0 : Number(oi.quantity_returned || 0);
            const pend = isNonReturnable ? 0 : qOut - qRet;
            const expDate = oi.expected_return_date
              ? String(oi.expected_return_date)
              : ogp.expected_return_date
                ? String(ogp.expected_return_date)
                : null;

            if ((reportKey === 'pending-return' || reportKey === 'vendor-outstanding') && pend <= 0) return null;
            if (reportKey === 'partial-return' && !(qRet > 0 && pend > 0)) return null;
            if (reportKey === 'overdue-assets' && (pend <= 0 || !expDate || expDate >= today)) return null;

            const effVendorId = oi.vendor_id || ogp.vendor_id;

            return {
              pass_number: ogp.pass_number,
              outward_date: ogp.outward_date,
              classification: isNonReturnable ? 'Non-Returnable' : 'Returnable',
              expected_return_date: isNonReturnable ? 'Not Applicable' : expDate,
              department: dM.get(String(ogp.requesting_department_id))?.name ?? null,
              vendor_destination: effVendorId
                ? vM.get(String(effVendorId))?.name ?? oi.destination_name ?? ogp.destination_name
                : oi.destination_name ?? ogp.destination_name,
              purpose: oi.purpose_name || opM.get(String(ogp.purpose_id))?.name || null,
              asset_name: oi.asset_name,
              serial_number: oi.serial_number,
              quantity_outward: qOut,
              quantity_returned: isNonReturnable ? 'N/A' : qRet,
              pending_return: isNonReturnable ? 'N/A' : pend,
              approval_status: ogp.approval_status,
              return_status: isNonReturnable ? 'Not Applicable' : ogp.return_status,
              vehicle_number: ogp.vehicle_number,
              security_verified_by: ogp.security_verified_by
                ? profM.get(String(ogp.security_verified_by))?.employee_name ?? null
                : null,
            };
          })
          .filter(Boolean);
        break;
      }

      // 12 DEDICATED NON-RETURNABLE REPORTS (SUPABASE)
      case 'non-ret-register':
      case 'non-ret-item-history':
      case 'non-ret-department':
      case 'non-ret-vendor':
      case 'non-ret-purpose':
      case 'non-ret-disposal-writeoff':
      case 'non-ret-donation-sale':
      case 'non-ret-approval-audit':
      case 'non-ret-security-dispatch':
      case 'non-ret-valuation':
      case 'non-ret-mixed-passes':
      case 'non-ret-pending-dispatch': {
        const [{ data: nrItemsRows }, { data: outPassesRows }, { data: assetsRows }, depts, cats, vendors, purposes, profiles, assetStatuses, { data: approvalStepsRows }] =
          await Promise.all([
            supa.from('outward_gate_pass_items').select('*').eq('movement_classification', 'non_returnable'),
            supa.from('outward_gate_passes').select('*').order('outward_date', { ascending: false }),
            supa.from('assets').select('id, asset_code, category_id, status_id, purchase_cost'),
            supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
            supaCachedSelect<Record<string, unknown>>(supa, 'asset_categories', 'id, name', 60_000),
            supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
            supaCachedSelect<Record<string, unknown>>(supa, 'outward_purposes', 'id, name', 60_000),
            supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
            supaCachedSelect<Record<string, unknown>>(supa, 'asset_statuses', 'id, name', 60_000),
            supa.from('approval_transactions').select('record_id, step_sequence, approver_role_name, decision, approver_id, remarks, decided_at').eq('module', 'outward_gate_passes'),
          ]);

        const pM = indexBy((outPassesRows || []) as Array<Record<string, unknown>>);
        const aM = indexBy((assetsRows || []) as Array<Record<string, unknown>>);
        const dM = indexBy(depts);
        const cM = indexBy(cats);
        const vM = indexBy(vendors);
        const opM = indexBy(purposes);
        const profM = indexBy(profiles);
        const statM = indexBy(assetStatuses);

        const stepsByPass = new Map<string, Array<Record<string, unknown>>>();
        for (const ar of (approvalStepsRows || []) as Array<Record<string, unknown>>) {
          const rid = String(ar.record_id);
          const list = stepsByPass.get(rid) || [];
          list.push(ar);
          stepsByPass.set(rid, list);
        }

        const enrichedNR = ((nrItemsRows || []) as Array<Record<string, unknown>>)
          .map((oi) => {
            const ogp = pM.get(String(oi.outward_pass_id));
            if (!ogp) return null;
            if (fromDate && String(ogp.outward_date || '') < fromDate) return null;
            if (toDate && String(ogp.outward_date || '') > toDate) return null;
            if (departmentId && String(ogp.requesting_department_id) !== departmentId) return null;
            const effVendorId = oi.vendor_id ? String(oi.vendor_id) : ogp.vendor_id ? String(ogp.vendor_id) : '';
            if (vendorId && effVendorId !== vendorId) return null;
            const asset = oi.asset_id ? aM.get(String(oi.asset_id)) : undefined;
            if (categoryId && String(asset?.category_id || '') !== categoryId) return null;

            const purposeName = String(
              oi.non_returnable_purpose ||
                oi.purpose_name ||
                (oi.purpose_id ? opM.get(String(oi.purpose_id))?.name : '') ||
                (ogp.purpose_id ? opM.get(String(ogp.purpose_id))?.name : '') ||
                'Permanent External Movement'
            );
            const vendorDest = effVendorId
              ? String(vM.get(effVendorId)?.name || oi.destination_name || ogp.destination_name)
              : String(oi.destination_name || ogp.destination_name || '—');

            return {
              pass_id: String(ogp.id),
              pass_number: String(ogp.pass_number),
              outward_date: String(ogp.outward_date),
              actual_dispatch_date: oi.actual_dispatch_date || ogp.actual_outward_at || null,
              department: String(dM.get(String(ogp.requesting_department_id))?.name || '—'),
              asset_code: asset?.asset_code ? String(asset.asset_code) : 'UNREG',
              asset_name: String(oi.asset_name),
              category: asset?.category_id ? String(cM.get(String(asset.category_id))?.name || '—') : 'Consumable',
              asset_status: asset?.status_id ? String(statM.get(String(asset.status_id))?.name || '—') : 'N/A',
              serial_number: oi.serial_number || '—',
              quantity: Number(oi.quantity_outward || 0),
              dispatched_qty: Number(oi.actual_dispatched_quantity || 0),
              unit: String(oi.unit || 'Nos'),
              purpose: purposeName,
              reason: oi.non_returnable_reason || oi.remarks || ogp.remarks || '—',
              vendor_recipient: vendorDest,
              estimated_value: Number(oi.estimated_value || 0),
              book_value: Number(oi.book_value || 0),
              approval_status: String(ogp.approval_status),
              lifecycle_status: String(oi.lifecycle_status || ogp.approval_status),
              requested_by: profM.get(String(ogp.requested_by))?.employee_name ?? null,
              vehicle_number: ogp.vehicle_number || '—',
              driver_name: ogp.driver_name || '—',
              security_verified_by: ogp.security_verified_by
                ? profM.get(String(ogp.security_verified_by))?.employee_name ?? null
                : null,
              has_returnable: Boolean(ogp.has_returnable),
              total_returnable_qty: Number(ogp.total_returnable_qty || 0),
              total_non_returnable_qty: Number(ogp.total_non_returnable_qty || 0),
            };
          })
          .filter((x): x is NonNullable<typeof x> => x !== null);

        if (reportKey === 'non-ret-register') {
          rows = enrichedNR.map((r) => ({
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            serial_number: r.serial_number,
            quantity: `${r.quantity} ${r.unit}`,
            purpose: r.purpose,
            vendor_recipient: r.vendor_recipient,
            estimated_value: r.estimated_value,
            book_value: r.book_value,
            approval_status: r.approval_status,
            lifecycle_status: r.lifecycle_status,
          }));
        } else if (reportKey === 'non-ret-item-history') {
          rows = enrichedNR.map((r) => ({
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            category: r.category,
            current_asset_status: r.asset_status,
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            dispatch_date: r.actual_dispatch_date || 'Pending',
            department: r.department,
            purpose: r.purpose,
            reason: r.reason,
            vendor_recipient: r.vendor_recipient,
            requested_by: r.requested_by,
          }));
        } else if (reportKey === 'non-ret-department') {
          const grp = new Map<string, { items: number; total_qty: number; est_val: number; book_val: number; dispatched_qty: number }>();
          for (const r of enrichedNR) {
            const c = grp.get(r.department) || { items: 0, total_qty: 0, est_val: 0, book_val: 0, dispatched_qty: 0 };
            c.items += 1;
            c.total_qty += r.quantity;
            c.est_val += r.estimated_value;
            c.book_val += r.book_value;
            c.dispatched_qty += r.approval_status === 'Approved & Dispatched' ? r.quantity : 0;
            grp.set(r.department, c);
          }
          rows = Array.from(grp.entries()).map(([department, v]) => ({
            department,
            line_items: v.items,
            total_requested_qty: v.total_qty,
            dispatched_qty: v.dispatched_qty,
            total_estimated_value: v.est_val,
            total_book_value: v.book_val,
          }));
        } else if (reportKey === 'non-ret-vendor') {
          const grp = new Map<string, { items: number; total_qty: number; est_val: number; book_val: number }>();
          for (const r of enrichedNR) {
            const c = grp.get(r.vendor_recipient) || { items: 0, total_qty: 0, est_val: 0, book_val: 0 };
            c.items += 1;
            c.total_qty += r.quantity;
            c.est_val += r.estimated_value;
            c.book_val += r.book_value;
            grp.set(r.vendor_recipient, c);
          }
          rows = Array.from(grp.entries()).map(([vendor_recipient, v]) => ({
            vendor_recipient,
            line_items: v.items,
            total_qty: v.total_qty,
            total_estimated_value: v.est_val,
            total_book_value: v.book_val,
          }));
        } else if (reportKey === 'non-ret-purpose') {
          const grp = new Map<string, { items: number; total_qty: number; est_val: number; book_val: number }>();
          for (const r of enrichedNR) {
            const c = grp.get(r.purpose) || { items: 0, total_qty: 0, est_val: 0, book_val: 0 };
            c.items += 1;
            c.total_qty += r.quantity;
            c.est_val += r.estimated_value;
            c.book_val += r.book_value;
            grp.set(r.purpose, c);
          }
          rows = Array.from(grp.entries()).map(([purpose_name, v]) => ({
            purpose: purpose_name,
            line_items: v.items,
            total_qty: v.total_qty,
            total_estimated_value: v.est_val,
            total_book_value: v.book_val,
          }));
        } else if (reportKey === 'non-ret-disposal-writeoff') {
          rows = enrichedNR
            .filter((r) => ['scrap', 'disposal', 'write-off', 'writeoff'].some((k) => r.purpose.toLowerCase().includes(k)))
            .map((r) => ({
              pass_number: r.pass_number,
              outward_date: r.outward_date,
              department: r.department,
              asset_code: r.asset_code,
              asset_name: r.asset_name,
              purpose: r.purpose,
              reason: r.reason,
              quantity: r.quantity,
              book_value: r.book_value,
              estimated_value: r.estimated_value,
              asset_status: r.asset_status,
              approval_status: r.approval_status,
            }));
        } else if (reportKey === 'non-ret-donation-sale') {
          rows = enrichedNR
            .filter((r) => ['donation', 'donated', 'sale', 'sold', 'exchange', 'transfer'].some((k) => r.purpose.toLowerCase().includes(k)))
            .map((r) => ({
              pass_number: r.pass_number,
              outward_date: r.outward_date,
              department: r.department,
              asset_code: r.asset_code,
              asset_name: r.asset_name,
              purpose: r.purpose,
              vendor_recipient: r.vendor_recipient,
              quantity: r.quantity,
              estimated_value: r.estimated_value,
              book_value: r.book_value,
              approval_status: r.approval_status,
              lifecycle_status: r.lifecycle_status,
            }));
        } else if (reportKey === 'non-ret-approval-audit') {
          rows = enrichedNR.map((r) => {
            const chain = (stepsByPass.get(r.pass_id) || [])
              .sort((a, b) => Number(a.step_sequence) - Number(b.step_sequence))
              .map((s) => `${s.step_sequence}.${s.approver_role_name}:${s.decision}${s.approver_id ? `(${profM.get(String(s.approver_id))?.employee_name || ''})` : ''}`)
              .join(' | ');
            return {
              pass_number: r.pass_number,
              outward_date: r.outward_date,
              department: r.department,
              asset_name: r.asset_name,
              purpose: r.purpose,
              requested_by: r.requested_by,
              approval_status: r.approval_status,
              approval_chain: chain || '—',
            };
          });
        } else if (reportKey === 'non-ret-security-dispatch') {
          rows = enrichedNR
            .filter((r) => r.approval_status === 'Approved & Dispatched' || r.actual_dispatch_date)
            .map((r) => ({
              pass_number: r.pass_number,
              dispatch_date: r.actual_dispatch_date || r.outward_date,
              department: r.department,
              asset_code: r.asset_code,
              asset_name: r.asset_name,
              quantity: `${r.dispatched_qty || r.quantity} ${r.unit}`,
              vendor_recipient: r.vendor_recipient,
              vehicle_number: r.vehicle_number,
              driver_name: r.driver_name,
              verified_by: r.security_verified_by || '—',
            }));
        } else if (reportKey === 'non-ret-valuation') {
          rows = enrichedNR.map((r) => ({
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            purpose: r.purpose,
            quantity: r.quantity,
            estimated_value: r.estimated_value,
            book_value: r.book_value,
            variance_est_minus_book: r.estimated_value - r.book_value,
            approval_status: r.approval_status,
          }));
        } else if (reportKey === 'non-ret-mixed-passes') {
          const seen = new Set<string>();
          rows = enrichedNR
            .filter((r) => {
              if (!r.has_returnable || seen.has(r.pass_id)) return false;
              seen.add(r.pass_id);
              return true;
            })
            .map((r) => ({
              pass_number: r.pass_number,
              outward_date: r.outward_date,
              department: r.department,
              vendor_recipient: r.vendor_recipient,
              returnable_qty: r.total_returnable_qty,
              non_returnable_qty: r.total_non_returnable_qty,
              total_outward_qty: r.total_returnable_qty + r.total_non_returnable_qty,
              approval_status: r.approval_status,
              requested_by: r.requested_by,
            }));
        } else if (reportKey === 'non-ret-pending-dispatch') {
          rows = enrichedNR
            .filter((r) => ['Pending Approval', 'In Review', 'Approved'].includes(r.approval_status))
            .map((r) => ({
              pass_number: r.pass_number,
              outward_date: r.outward_date,
              department: r.department,
              asset_code: r.asset_code,
              asset_name: r.asset_name,
              quantity: `${r.quantity} ${r.unit}`,
              purpose: r.purpose,
              vendor_recipient: r.vendor_recipient,
              approval_status: r.approval_status,
              requested_by: r.requested_by,
            }));
        }
        break;
      }

      case 'repair-history':
      case 'repair-cost-analysis': {
        const [{ data: repairsRows }, depts, vendors, repStats] = await Promise.all([
          supa
            .from('repair_requests')
            .select('repair_number, asset_id, vendor_id, repair_status_id, quotation_number, estimated_cost, actual_cost, approval_status, created_at')
            .order('created_at', { ascending: false }),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, name', 30_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'repair_statuses', 'id, name', 60_000),
        ]);
        const repairs = (repairsRows || []) as Array<Record<string, unknown>>;
        const assetIds = [...new Set(repairs.map((r) => String(r.asset_id)).filter(Boolean))];
        const assetsRes =
          assetIds.length > 0
            ? await supa
                .from('assets')
                .select('id, asset_code, asset_name, current_department_id')
                .in('id', assetIds)
            : { data: [] };

        const aM = indexBy((assetsRes.data || []) as Array<Record<string, unknown>>);
        const dM = indexBy(depts);
        const vM = indexBy(vendors);
        const rsM = indexBy(repStats);
        rows = repairs.map((r) => {
          const a = aM.get(String(r.asset_id));
          return {
            repair_number: r.repair_number,
            asset_code: a?.asset_code ?? null,
            asset_name: a?.asset_name ?? null,
            department: a?.current_department_id ? dM.get(String(a.current_department_id))?.name ?? null : null,
            vendor: r.vendor_id ? vM.get(String(r.vendor_id))?.name ?? null : null,
            repair_status: r.repair_status_id ? rsM.get(String(r.repair_status_id))?.name ?? null : null,
            quotation_number: r.quotation_number,
            estimated_cost: r.estimated_cost,
            actual_cost: r.actual_cost,
            approval_status: r.approval_status,
            created_at: r.created_at,
          };
        });
        break;
      }

      case 'department-custody': {
        const [{ data: custsRows }, depts, emps, locs] = await Promise.all([
          supa
            .from('asset_custody')
            .select('asset_id, department_id, employee_id, location_id, assignment_date, handover_date, acknowledged, is_current')
            .order('assignment_date', { ascending: false }),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'employees', 'id, name', 30_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 60_000),
        ]);
        const custs = (custsRows || []) as Array<Record<string, unknown>>;
        const assetIds = [...new Set(custs.map((c) => String(c.asset_id)).filter(Boolean))];
        const assetsRes =
          assetIds.length > 0
            ? await supa.from('assets').select('id, asset_code, asset_name').in('id', assetIds)
            : { data: [] };
        const aM = indexBy((assetsRes.data || []) as Array<Record<string, unknown>>);
        const dM = indexBy(depts);
        const eM = indexBy(emps);
        const lM = indexBy(locs);
        rows = custs.map((c) => {
          const a = aM.get(String(c.asset_id));
          return {
            asset_code: a?.asset_code ?? null,
            asset_name: a?.asset_name ?? null,
            department: dM.get(String(c.department_id))?.name ?? null,
            custodian_name: eM.get(String(c.employee_id))?.name ?? null,
            location: c.location_id ? lM.get(String(c.location_id))?.name ?? null : null,
            assignment_date: c.assignment_date,
            handover_date: c.handover_date,
            acknowledged: c.acknowledged,
            is_current: c.is_current,
          };
        });
        break;
      }

      case 'asset-transfer': {
        const [{ data: trfsRows }, depts, reasons, profiles] = await Promise.all([
          supa
            .from('asset_transfers')
            .select('transfer_number, transfer_date, from_department_id, to_department_id, transfer_reason_id, status, acknowledged, requested_by')
            .order('transfer_date', { ascending: false }),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'transfer_reasons', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
        ]);
        const trfs = (trfsRows || []) as Array<Record<string, unknown>>;
        const dM = indexBy(depts);
        const rM = indexBy(reasons);
        const pM = indexBy(profiles);
        rows = trfs.map((t) => ({
          transfer_number: t.transfer_number,
          transfer_date: t.transfer_date,
          from_department: dM.get(String(t.from_department_id))?.name ?? null,
          to_department: dM.get(String(t.to_department_id))?.name ?? null,
          reason: rM.get(String(t.transfer_reason_id))?.name ?? null,
          status: t.status,
          acknowledged: t.acknowledged,
          requested_by: pM.get(String(t.requested_by))?.employee_name ?? null,
        }));
        break;
      }

      case 'asset-movement-history':
      case 'asset-utilization': {
        const [{ data: assetsRows }, depts, stats, { data: outItemsRows }, { data: repairsRows }, { data: trfItemsRows }] = await Promise.all([
          supa
            .from('assets')
            .select('id, asset_code, asset_name, current_department_id, status_id')
            .order('asset_code', { ascending: true }),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_statuses', 'id, name', 60_000),
          supa.from('outward_gate_pass_items').select('asset_id'),
          supa.from('repair_requests').select('asset_id'),
          supa.from('asset_transfer_items').select('asset_id'),
        ]);
        const assets = (assetsRows || []) as Array<Record<string, unknown>>;
        const outCount = new Map<string, number>();
        for (const oi of (outItemsRows || []) as Array<Record<string, unknown>>) {
          if (oi.asset_id) outCount.set(String(oi.asset_id), (outCount.get(String(oi.asset_id)) || 0) + 1);
        }
        const repCount = new Map<string, number>();
        for (const r of (repairsRows || []) as Array<Record<string, unknown>>) {
          if (r.asset_id) repCount.set(String(r.asset_id), (repCount.get(String(r.asset_id)) || 0) + 1);
        }
        const trfCount = new Map<string, number>();
        for (const ti of (trfItemsRows || []) as Array<Record<string, unknown>>) {
          if (ti.asset_id) trfCount.set(String(ti.asset_id), (trfCount.get(String(ti.asset_id)) || 0) + 1);
        }

        const dM = indexBy(depts);
        const sM = indexBy(stats);
        rows = assets.map((a) => ({
          asset_code: a.asset_code,
          asset_name: a.asset_name,
          current_department: dM.get(String(a.current_department_id))?.name ?? null,
          current_status: sM.get(String(a.status_id))?.name ?? null,
          outward_trips: outCount.get(String(a.id)) || 0,
          repair_count: repCount.get(String(a.id)) || 0,
          transfer_count: trfCount.get(String(a.id)) || 0,
        }));
        break;
      }

      case 'vendor-performance': {
        const [vendors, { data: assetsRows }, { data: outPassesRows }, { data: outItemsRows }, { data: repairsRows }] = await Promise.all([
          supaCachedSelect<Record<string, unknown>>(supa, 'vendors', 'id, code, name, vendor_type, city', 30_000, 'name', true),
          supa.from('assets').select('vendor_id'),
          supa.from('outward_gate_passes').select('id, vendor_id, approval_status'),
          supa.from('outward_gate_pass_items').select('outward_pass_id, quantity_outward, quantity_returned, movement_classification'),
          supa.from('repair_requests').select('vendor_id'),
        ]);
        const outPasses = (outPassesRows || []) as Array<Record<string, unknown>>;
        const passM = indexBy(outPasses);
        const assetsByVendor = new Map<string, number>();
        for (const a of (assetsRows || []) as Array<Record<string, unknown>>) {
          if (a.vendor_id) assetsByVendor.set(String(a.vendor_id), (assetsByVendor.get(String(a.vendor_id)) || 0) + 1);
        }
        const dispatchesByVendor = new Map<string, number>();
        for (const o of outPasses) {
          if (o.vendor_id) dispatchesByVendor.set(String(o.vendor_id), (dispatchesByVendor.get(String(o.vendor_id)) || 0) + 1);
        }
        const pendingByVendor = new Map<string, number>();
        for (const oi of (outItemsRows || []) as Array<Record<string, unknown>>) {
          if (String(oi.movement_classification || 'returnable') === 'non_returnable') continue;
          const p = passM.get(String(oi.outward_pass_id));
          if (p && p.vendor_id && p.approval_status === 'Approved & Dispatched') {
            const pend = Math.max(0, Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0));
            pendingByVendor.set(String(p.vendor_id), (pendingByVendor.get(String(p.vendor_id)) || 0) + pend);
          }
        }
        const repairsByVendor = new Map<string, number>();
        for (const r of (repairsRows || []) as Array<Record<string, unknown>>) {
          if (r.vendor_id) repairsByVendor.set(String(r.vendor_id), (repairsByVendor.get(String(r.vendor_id)) || 0) + 1);
        }

        rows = vendors.map((v) => ({
          code: v.code,
          vendor_name: v.name,
          vendor_type: v.vendor_type,
          city: v.city,
          assets_supplied: assetsByVendor.get(String(v.id)) || 0,
          outward_dispatches: dispatchesByVendor.get(String(v.id)) || 0,
          pending_returns: pendingByVendor.get(String(v.id)) || 0,
          repair_tickets: repairsByVendor.get(String(v.id)) || 0,
        }));
        break;
      }

      case 'user-activity-audit': {
        const { data } = await supa
          .from('audit_logs')
          .select('created_at, username, action, module, record_id, ip_address')
          .order('created_at', { ascending: false })
          .limit(300);
        rows = data || [];
        break;
      }

      case 'master-modification-history': {
        const { data } = await supa
          .from('master_change_logs')
          .select('created_at, master_table, action, changed_by_username, record_id')
          .order('created_at', { ascending: false })
          .limit(300);
        rows = data || [];
        break;
      }

      case 'asset-verification': {
        const [{ data: assetsRows }, depts, locs, conds, stats] = await Promise.all([
          supa
            .from('assets')
            .select('asset_code, asset_name, current_department_id, current_location_id, condition_id, status_id, updated_at')
            .order('asset_code', { ascending: true }),
          supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'locations', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_conditions', 'id, name', 60_000),
          supaCachedSelect<Record<string, unknown>>(supa, 'asset_statuses', 'id, name', 60_000),
        ]);
        const dM = indexBy(depts);
        const lM = indexBy(locs);
        const cM = indexBy(conds);
        const sM = indexBy(stats);
        rows = ((assetsRows || []) as Array<Record<string, unknown>>).map((a) => ({
          asset_code: a.asset_code,
          asset_name: a.asset_name,
          department: dM.get(String(a.current_department_id))?.name ?? null,
          location: a.current_location_id ? lM.get(String(a.current_location_id))?.name ?? null : null,
          condition: cM.get(String(a.condition_id))?.name ?? null,
          status: sM.get(String(a.status_id))?.name ?? null,
          last_checked: a.updated_at,
        }));
        break;
      }

      default:
        rows = [];
    }

    res.json({ reportKey, rows });
    return;
  }

  let rows: unknown[] = [];

  switch (reportKey) {
    case 'complete-asset-register':
    case 'department-asset-register':
    case 'category-asset-register':
    case 'damaged-assets':
    case 'lost-scrapped-assets':
    case 'amc-warranty-expiry': {
      const where: string[] = ['1=1'];
      const params: SqlVal[] = [];
      if (departmentId) { where.push('a.current_department_id = ?'); params.push(departmentId); }
      if (vendorId) { where.push('a.vendor_id = ?'); params.push(vendorId); }
      if (categoryId) { where.push('a.category_id = ?'); params.push(categoryId); }
      if (reportKey === 'damaged-assets') where.push("cond.code IN ('DMG','NFN')");
      if (reportKey === 'lost-scrapped-assets') where.push("st.code IN ('LOST','SCR','DSP','WRITEOFF')");
      if (reportKey === 'amc-warranty-expiry') where.push('(a.warranty_end_date IS NOT NULL OR a.amc_end_date IS NOT NULL)');

      rows = db
        .prepare(
          `SELECT a.asset_code, a.asset_name, ac.name AS category, atp.name AS asset_type,
                  d.name AS department, l.name AS location, v.name AS vendor,
                  a.serial_number, a.quantity, a.purchase_date, a.purchase_cost,
                  a.warranty_end_date, a.amc_end_date, cond.name AS condition, st.name AS status
           FROM assets a
           LEFT JOIN asset_categories ac ON ac.id = a.category_id
           LEFT JOIN asset_types atp ON atp.id = a.asset_type_id
           LEFT JOIN departments d ON d.id = a.current_department_id
           LEFT JOIN locations l ON l.id = a.current_location_id
           LEFT JOIN vendors v ON v.id = a.vendor_id
           LEFT JOIN asset_conditions cond ON cond.id = a.condition_id
           LEFT JOIN asset_statuses st ON st.id = a.status_id
           WHERE ${where.join(' AND ')}
           ORDER BY d.name, ac.name, a.asset_code`
        )
        .all(...params);
      break;
    }

    case 'inward-register':
    case 'monthly-summary': {
      const where: string[] = ['1=1'];
      const params: SqlVal[] = [];
      if (fromDate) { where.push('igp.inward_date >= ?'); params.push(fromDate); }
      if (toDate) { where.push('igp.inward_date <= ?'); params.push(toDate); }
      if (departmentId) { where.push('igp.receiving_department_id = ?'); params.push(departmentId); }
      if (vendorId) { where.push('igp.vendor_id = ?'); params.push(vendorId); }

      rows = db
        .prepare(
          `SELECT igp.pass_number, igp.inward_date, it.name AS inward_type,
                  v.name AS vendor, d.name AS department,
                  ogp.pass_number AS ref_outward_pass, ii.asset_name,
                  ii.quantity_received, ii.quantity_accepted, ii.quantity_rejected,
                  ii.condition_on_return, igp.approval_status, p.employee_name AS received_by
           FROM inward_gate_passes igp
           JOIN inward_gate_pass_items ii ON ii.inward_pass_id = igp.id
           LEFT JOIN inward_types it ON it.id = igp.inward_type_id
           LEFT JOIN vendors v ON v.id = igp.vendor_id
           LEFT JOIN departments d ON d.id = igp.receiving_department_id
           LEFT JOIN outward_gate_passes ogp ON ogp.id = igp.reference_outward_pass_id
           LEFT JOIN profiles p ON p.id = igp.received_by
           WHERE ${where.join(' AND ')}
           ORDER BY igp.inward_date DESC`
        )
        .all(...params);
      break;
    }

    case 'outward-register':
    case 'pending-return':
    case 'partial-return':
    case 'overdue-assets':
    case 'vendor-outstanding':
    case 'security-gate-movement':
    case 'approval-pending':
    case 'rejected-transactions': {
      const where: string[] = ['1=1'];
      const params: SqlVal[] = [];
      if (fromDate) { where.push('ogp.outward_date >= ?'); params.push(fromDate); }
      if (toDate) { where.push('ogp.outward_date <= ?'); params.push(toDate); }
      if (departmentId) { where.push('ogp.requesting_department_id = ?'); params.push(departmentId); }
      if (vendorId) { where.push('COALESCE(oi.vendor_id, ogp.vendor_id) = ?'); params.push(vendorId); }
      if (status) { where.push('ogp.return_status = ?'); params.push(status); }

      if (reportKey === 'pending-return' || reportKey === 'vendor-outstanding') {
        where.push("ogp.approval_status = 'Approved & Dispatched' AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable' AND (oi.quantity_outward - oi.quantity_returned) > 0");
      }
      if (reportKey === 'partial-return') {
        where.push("COALESCE(oi.movement_classification, 'returnable') != 'non_returnable' AND oi.quantity_returned > 0 AND (oi.quantity_outward - oi.quantity_returned) > 0");
      }
      if (reportKey === 'overdue-assets') {
        where.push("ogp.approval_status = 'Approved & Dispatched' AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable' AND COALESCE(oi.expected_return_date, ogp.expected_return_date) IS NOT NULL AND COALESCE(oi.expected_return_date, ogp.expected_return_date) < ? AND (oi.quantity_outward - oi.quantity_returned) > 0");
        params.push(today);
      }
      if (reportKey === 'security-gate-movement') {
        where.push('ogp.security_verified_at IS NOT NULL');
      }
      if (reportKey === 'approval-pending') {
        where.push("ogp.approval_status IN ('Pending Approval', 'In Review')");
      }
      if (reportKey === 'rejected-transactions') {
        where.push("ogp.approval_status = 'Rejected'");
      }

      rows = db
        .prepare(
          `SELECT ogp.pass_number, ogp.outward_date,
                  CASE WHEN oi.movement_classification = 'non_returnable' THEN 'Non-Returnable' ELSE 'Returnable' END AS classification,
                  CASE WHEN oi.movement_classification = 'non_returnable' THEN 'Not Applicable' ELSE COALESCE(oi.expected_return_date, ogp.expected_return_date) END AS expected_return_date,
                  d.name AS department, COALESCE(v.name, oi.destination_name, ogp.destination_name) AS vendor_destination,
                  COALESCE(oi.purpose_name, op.name) AS purpose, oi.asset_name, oi.serial_number,
                  oi.quantity_outward,
                  CASE WHEN oi.movement_classification = 'non_returnable' THEN 'N/A' ELSE CAST(oi.quantity_returned AS TEXT) END AS quantity_returned,
                  CASE WHEN oi.movement_classification = 'non_returnable' THEN 'N/A' ELSE CAST((oi.quantity_outward - oi.quantity_returned) AS TEXT) END AS pending_return,
                  ogp.approval_status,
                  CASE WHEN oi.movement_classification = 'non_returnable' THEN 'Not Applicable' ELSE ogp.return_status END AS return_status,
                  ogp.vehicle_number, sp.employee_name AS security_verified_by
           FROM outward_gate_passes ogp
           JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
           LEFT JOIN departments d ON d.id = ogp.requesting_department_id
           LEFT JOIN vendors v ON v.id = COALESCE(oi.vendor_id, ogp.vendor_id)
           LEFT JOIN outward_purposes op ON op.id = COALESCE(oi.purpose_id, ogp.purpose_id)
           LEFT JOIN profiles sp ON sp.id = ogp.security_verified_by
           WHERE ${where.join(' AND ')}
           ORDER BY ogp.outward_date DESC`
        )
        .all(...params);
      break;
    }

    // 12 DEDICATED NON-RETURNABLE REPORTS (SQLITE)
    case 'non-ret-register':
    case 'non-ret-item-history':
    case 'non-ret-department':
    case 'non-ret-vendor':
    case 'non-ret-purpose':
    case 'non-ret-disposal-writeoff':
    case 'non-ret-donation-sale':
    case 'non-ret-approval-audit':
    case 'non-ret-security-dispatch':
    case 'non-ret-valuation':
    case 'non-ret-mixed-passes':
    case 'non-ret-pending-dispatch': {
      const where: string[] = ["oi.movement_classification = 'non_returnable'"];
      const params: SqlVal[] = [];
      if (fromDate) { where.push('ogp.outward_date >= ?'); params.push(fromDate); }
      if (toDate) { where.push('ogp.outward_date <= ?'); params.push(toDate); }
      if (departmentId) { where.push('ogp.requesting_department_id = ?'); params.push(departmentId); }
      if (vendorId) { where.push('COALESCE(oi.vendor_id, ogp.vendor_id) = ?'); params.push(vendorId); }
      if (categoryId) { where.push('a.category_id = ?'); params.push(categoryId); }

      const nrBase = db
        .prepare(
          `SELECT ogp.id AS pass_id, ogp.pass_number, ogp.outward_date,
                  COALESCE(oi.actual_dispatch_date, ogp.actual_outward_at) AS actual_dispatch_date,
                  d.name AS department,
                  COALESCE(a.asset_code, 'UNREG') AS asset_code,
                  oi.asset_name,
                  COALESCE(ac.name, 'Consumable') AS category,
                  COALESCE(st.name, 'N/A') AS asset_status,
                  COALESCE(oi.serial_number, '—') AS serial_number,
                  oi.quantity_outward AS quantity,
                  COALESCE(oi.actual_dispatched_quantity, 0) AS dispatched_qty,
                  COALESCE(oi.unit, 'Nos') AS unit,
                  COALESCE(oi.non_returnable_purpose, oi.purpose_name, op.name, 'Permanent External Movement') AS purpose,
                  COALESCE(oi.non_returnable_reason, oi.remarks, ogp.remarks, '—') AS reason,
                  COALESCE(v.name, oi.destination_name, ogp.destination_name, '—') AS vendor_recipient,
                  COALESCE(oi.estimated_value, 0) AS estimated_value,
                  COALESCE(oi.book_value, 0) AS book_value,
                  ogp.approval_status,
                  COALESCE(oi.lifecycle_status, ogp.approval_status) AS lifecycle_status,
                  rp.employee_name AS requested_by,
                  COALESCE(ogp.vehicle_number, '—') AS vehicle_number,
                  COALESCE(ogp.driver_name, '—') AS driver_name,
                  sp.employee_name AS security_verified_by,
                  COALESCE(ogp.has_returnable, 0) AS has_returnable,
                  COALESCE(ogp.total_returnable_qty, 0) AS total_returnable_qty,
                  COALESCE(ogp.total_non_returnable_qty, 0) AS total_non_returnable_qty
           FROM outward_gate_pass_items oi
           JOIN outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
           LEFT JOIN assets a ON a.id = oi.asset_id
           LEFT JOIN asset_categories ac ON ac.id = a.category_id
           LEFT JOIN asset_statuses st ON st.id = a.status_id
           LEFT JOIN departments d ON d.id = ogp.requesting_department_id
           LEFT JOIN vendors v ON v.id = COALESCE(oi.vendor_id, ogp.vendor_id)
           LEFT JOIN outward_purposes op ON op.id = COALESCE(oi.purpose_id, ogp.purpose_id)
           LEFT JOIN profiles rp ON rp.id = ogp.requested_by
           LEFT JOIN profiles sp ON sp.id = ogp.security_verified_by
           WHERE ${where.join(' AND ')}
           ORDER BY ogp.outward_date DESC`
        )
        .all(...params) as Array<Record<string, unknown>>;

      if (reportKey === 'non-ret-register') {
        rows = nrBase.map((r) => ({
          pass_number: r.pass_number,
          outward_date: r.outward_date,
          department: r.department,
          asset_code: r.asset_code,
          asset_name: r.asset_name,
          serial_number: r.serial_number,
          quantity: `${r.quantity} ${r.unit}`,
          purpose: r.purpose,
          vendor_recipient: r.vendor_recipient,
          estimated_value: r.estimated_value,
          book_value: r.book_value,
          approval_status: r.approval_status,
          lifecycle_status: r.lifecycle_status,
        }));
      } else if (reportKey === 'non-ret-item-history') {
        rows = nrBase.map((r) => ({
          asset_code: r.asset_code,
          asset_name: r.asset_name,
          category: r.category,
          current_asset_status: r.asset_status,
          pass_number: r.pass_number,
          outward_date: r.outward_date,
          dispatch_date: r.actual_dispatch_date || 'Pending',
          department: r.department,
          purpose: r.purpose,
          reason: r.reason,
          vendor_recipient: r.vendor_recipient,
          requested_by: r.requested_by,
        }));
      } else if (reportKey === 'non-ret-department') {
        const grp = new Map<string, { items: number; total_qty: number; est_val: number; book_val: number; dispatched_qty: number }>();
        for (const r of nrBase) {
          const k = String(r.department);
          const c = grp.get(k) || { items: 0, total_qty: 0, est_val: 0, book_val: 0, dispatched_qty: 0 };
          c.items += 1;
          c.total_qty += Number(r.quantity || 0);
          c.est_val += Number(r.estimated_value || 0);
          c.book_val += Number(r.book_value || 0);
          if (r.approval_status === 'Approved & Dispatched') c.dispatched_qty += Number(r.quantity || 0);
          grp.set(k, c);
        }
        rows = Array.from(grp.entries()).map(([department, v]) => ({
          department,
          line_items: v.items,
          total_requested_qty: v.total_qty,
          dispatched_qty: v.dispatched_qty,
          total_estimated_value: v.est_val,
          total_book_value: v.book_val,
        }));
      } else if (reportKey === 'non-ret-vendor') {
        const grp = new Map<string, { items: number; total_qty: number; est_val: number; book_val: number }>();
        for (const r of nrBase) {
          const k = String(r.vendor_recipient);
          const c = grp.get(k) || { items: 0, total_qty: 0, est_val: 0, book_val: 0 };
          c.items += 1;
          c.total_qty += Number(r.quantity || 0);
          c.est_val += Number(r.estimated_value || 0);
          c.book_val += Number(r.book_value || 0);
          grp.set(k, c);
        }
        rows = Array.from(grp.entries()).map(([vendor_recipient, v]) => ({
          vendor_recipient,
          line_items: v.items,
          total_qty: v.total_qty,
          total_estimated_value: v.est_val,
          total_book_value: v.book_val,
        }));
      } else if (reportKey === 'non-ret-purpose') {
        const grp = new Map<string, { items: number; total_qty: number; est_val: number; book_val: number }>();
        for (const r of nrBase) {
          const k = String(r.purpose);
          const c = grp.get(k) || { items: 0, total_qty: 0, est_val: 0, book_val: 0 };
          c.items += 1;
          c.total_qty += Number(r.quantity || 0);
          c.est_val += Number(r.estimated_value || 0);
          c.book_val += Number(r.book_value || 0);
          grp.set(k, c);
        }
        rows = Array.from(grp.entries()).map(([purpose_name, v]) => ({
          purpose: purpose_name,
          line_items: v.items,
          total_qty: v.total_qty,
          total_estimated_value: v.est_val,
          total_book_value: v.book_val,
        }));
      } else if (reportKey === 'non-ret-disposal-writeoff') {
        rows = nrBase
          .filter((r) => ['scrap', 'disposal', 'write-off', 'writeoff'].some((k) => String(r.purpose).toLowerCase().includes(k)))
          .map((r) => ({
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            purpose: r.purpose,
            reason: r.reason,
            quantity: r.quantity,
            book_value: r.book_value,
            estimated_value: r.estimated_value,
            asset_status: r.asset_status,
            approval_status: r.approval_status,
          }));
      } else if (reportKey === 'non-ret-donation-sale') {
        rows = nrBase
          .filter((r) => ['donation', 'donated', 'sale', 'sold', 'exchange', 'transfer'].some((k) => String(r.purpose).toLowerCase().includes(k)))
          .map((r) => ({
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            purpose: r.purpose,
            vendor_recipient: r.vendor_recipient,
            quantity: r.quantity,
            estimated_value: r.estimated_value,
            book_value: r.book_value,
            approval_status: r.approval_status,
            lifecycle_status: r.lifecycle_status,
          }));
      } else if (reportKey === 'non-ret-approval-audit') {
        const stepsQ = db.prepare(
          `SELECT ar.step_sequence, ar.approver_role_name, ar.decision, p.employee_name AS approver_name
           FROM approval_transactions ar
           LEFT JOIN profiles p ON p.id = ar.approver_id
           WHERE ar.module = 'outward_gate_passes' AND ar.record_id = ?
           ORDER BY ar.step_sequence`
        );
        rows = nrBase.map((r) => {
          const steps = stepsQ.all(String(r.pass_id)) as Array<Record<string, unknown>>;
          const chain = steps
            .map((s) => `${s.step_sequence}.${s.approver_role_name}:${s.decision}${s.approver_name ? `(${s.approver_name})` : ''}`)
            .join(' | ');
          return {
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            asset_name: r.asset_name,
            purpose: r.purpose,
            requested_by: r.requested_by,
            approval_status: r.approval_status,
            approval_chain: chain || '—',
          };
        });
      } else if (reportKey === 'non-ret-security-dispatch') {
        rows = nrBase
          .filter((r) => r.approval_status === 'Approved & Dispatched' || r.actual_dispatch_date)
          .map((r) => ({
            pass_number: r.pass_number,
            dispatch_date: r.actual_dispatch_date || r.outward_date,
            department: r.department,
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            quantity: `${r.dispatched_qty || r.quantity} ${r.unit}`,
            vendor_recipient: r.vendor_recipient,
            vehicle_number: r.vehicle_number,
            driver_name: r.driver_name,
            verified_by: r.security_verified_by || '—',
          }));
      } else if (reportKey === 'non-ret-valuation') {
        rows = nrBase.map((r) => ({
          pass_number: r.pass_number,
          outward_date: r.outward_date,
          department: r.department,
          asset_code: r.asset_code,
          asset_name: r.asset_name,
          purpose: r.purpose,
          quantity: r.quantity,
          estimated_value: r.estimated_value,
          book_value: r.book_value,
          variance_est_minus_book: Number(r.estimated_value || 0) - Number(r.book_value || 0),
          approval_status: r.approval_status,
        }));
      } else if (reportKey === 'non-ret-mixed-passes') {
        const seen = new Set<string>();
        rows = nrBase
          .filter((r) => {
            if (!Number(r.has_returnable) || seen.has(String(r.pass_id))) return false;
            seen.add(String(r.pass_id));
            return true;
          })
          .map((r) => ({
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            vendor_recipient: r.vendor_recipient,
            returnable_qty: r.total_returnable_qty,
            non_returnable_qty: r.total_non_returnable_qty,
            total_outward_qty: Number(r.total_returnable_qty || 0) + Number(r.total_non_returnable_qty || 0),
            approval_status: r.approval_status,
            requested_by: r.requested_by,
          }));
      } else if (reportKey === 'non-ret-pending-dispatch') {
        rows = nrBase
          .filter((r) => ['Pending Approval', 'In Review', 'Approved'].includes(String(r.approval_status)))
          .map((r) => ({
            pass_number: r.pass_number,
            outward_date: r.outward_date,
            department: r.department,
            asset_code: r.asset_code,
            asset_name: r.asset_name,
            quantity: `${r.quantity} ${r.unit}`,
            purpose: r.purpose,
            vendor_recipient: r.vendor_recipient,
            approval_status: r.approval_status,
            requested_by: r.requested_by,
          }));
      }
      break;
    }

    case 'repair-history':
    case 'repair-cost-analysis': {
      rows = db
        .prepare(
          `SELECT r.repair_number, a.asset_code, a.asset_name, d.name AS department,
                  v.name AS vendor, rs.name AS repair_status, r.quotation_number,
                  r.estimated_cost, r.actual_cost, r.approval_status, r.created_at
           FROM repair_requests r
           JOIN assets a ON a.id = r.asset_id
           LEFT JOIN departments d ON d.id = a.current_department_id
           LEFT JOIN vendors v ON v.id = r.vendor_id
           LEFT JOIN repair_statuses rs ON rs.id = r.repair_status_id
           ORDER BY r.created_at DESC`
        )
        .all();
      break;
    }

    case 'department-custody': {
      rows = db
        .prepare(
          `SELECT a.asset_code, a.asset_name, d.name AS department, e.name AS custodian_name,
                  l.name AS location, c.assignment_date, c.handover_date, c.acknowledged, c.is_current
           FROM asset_custody c
           JOIN assets a ON a.id = c.asset_id
           LEFT JOIN departments d ON d.id = c.department_id
           LEFT JOIN employees e ON e.id = c.employee_id
           LEFT JOIN locations l ON l.id = c.location_id
           ORDER BY c.is_current DESC, c.assignment_date DESC`
        )
        .all();
      break;
    }

    case 'asset-transfer': {
      rows = db
        .prepare(
          `SELECT t.transfer_number, t.transfer_date, fd.name AS from_department, td.name AS to_department,
                  tr.name AS reason, t.status, t.acknowledged, rp.employee_name AS requested_by
           FROM asset_transfers t
           LEFT JOIN departments fd ON fd.id = t.from_department_id
           LEFT JOIN departments td ON td.id = t.to_department_id
           LEFT JOIN transfer_reasons tr ON tr.id = t.transfer_reason_id
           LEFT JOIN profiles rp ON rp.id = t.requested_by
           ORDER BY t.transfer_date DESC`
        )
        .all();
      break;
    }

    case 'asset-movement-history':
    case 'asset-utilization': {
      rows = db
        .prepare(
          `SELECT a.asset_code, a.asset_name, d.name AS current_department, st.name AS current_status,
                  (SELECT COUNT(*) FROM outward_gate_pass_items oi WHERE oi.asset_id = a.id) AS outward_trips,
                  (SELECT COUNT(*) FROM repair_requests r WHERE r.asset_id = a.id) AS repair_count,
                  (SELECT COUNT(*) FROM asset_transfer_items ti WHERE ti.asset_id = a.id) AS transfer_count
           FROM assets a
           LEFT JOIN departments d ON d.id = a.current_department_id
           LEFT JOIN asset_statuses st ON st.id = a.status_id
           ORDER BY outward_trips DESC, a.asset_code`
        )
        .all();
      break;
    }

    case 'vendor-performance': {
      rows = db
        .prepare(
          `SELECT v.code, v.name AS vendor_name, v.vendor_type, v.city,
                  (SELECT COUNT(*) FROM assets a WHERE a.vendor_id = v.id) AS assets_supplied,
                  (SELECT COUNT(*) FROM outward_gate_passes o WHERE o.vendor_id = v.id) AS outward_dispatches,
                  (SELECT COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0)
                   FROM outward_gate_pass_items oi
                   JOIN outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
                   WHERE ogp.vendor_id = v.id
                     AND ogp.approval_status = 'Approved & Dispatched'
                     AND COALESCE(oi.movement_classification, 'returnable') != 'non_returnable') AS pending_returns,
                  (SELECT COUNT(*) FROM repair_requests r WHERE r.vendor_id = v.id) AS repair_tickets
           FROM vendors v ORDER BY v.name`
        )
        .all();
      break;
    }

    case 'user-activity-audit': {
      rows = db
        .prepare('SELECT created_at, username, action, module, record_id, ip_address FROM audit_logs ORDER BY created_at DESC LIMIT 300')
        .all();
      break;
    }

    case 'master-modification-history': {
      rows = db
        .prepare('SELECT created_at, master_table, action, changed_by_username, record_id FROM master_change_logs ORDER BY created_at DESC LIMIT 300')
        .all();
      break;
    }

    case 'asset-verification': {
      rows = db
        .prepare(
          `SELECT a.asset_code, a.asset_name, d.name AS department, l.name AS location,
                  cond.name AS condition, st.name AS status, a.updated_at AS last_checked
           FROM assets a
           LEFT JOIN departments d ON d.id = a.current_department_id
           LEFT JOIN locations l ON l.id = a.current_location_id
           LEFT JOIN asset_conditions cond ON cond.id = a.condition_id
           LEFT JOIN asset_statuses st ON st.id = a.status_id
           ORDER BY a.asset_code`
        )
        .all();
      break;
    }

    default:
      rows = [];
  }

  res.json({ reportKey, rows });
});

opsRouter.post('/reports/export-audit', async (req: AuthenticatedRequest, res) => {
  const { reportKey, format } = (req.body || {}) as { reportKey?: string; format?: string };
  const supa = getSupabaseAdmin();
  if (supa) {
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'REPORT_EXPORTED',
      module: 'Reports',
      newValue: { report: reportKey, format },
      ipAddress: req.ip,
    });
    res.json({ logged: true });
    return;
  }

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'REPORT_EXPORTED',
    module: 'Reports',
    newValue: { report: reportKey, format },
    ipAddress: req.ip,
  });
  res.json({ logged: true });
});

// ============================================================================
// NOTIFICATIONS, AUDIT TRAIL & SYSTEM SETTINGS (§19, §20, §23)
// ============================================================================
opsRouter.get('/notifications', async (req: AuthenticatedRequest, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    let q = supa.from('notifications').select('*');
    if (req.user!.role_name !== 'Super Administrator') {
      q = q.or(
        `recipient_user_id.eq.${postgrestQuote(req.user!.id)},recipient_role.eq.${postgrestQuote(req.user!.role_name)}`
      );
    }
    const { data } = await q.order('created_at', { ascending: false }).limit(100);
    res.json({ notifications: data || [] });
    return;
  }

  const rows = db
    .prepare(
      `SELECT * FROM notifications
       WHERE recipient_user_id = ? OR recipient_role = ? OR ? = 'Super Administrator'
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(req.user!.id, req.user!.role_name, req.user!.role_name);
  res.json({ notifications: rows });
});

opsRouter.patch('/notifications/:id/read', async (req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    await supa.from('notifications').update({ is_read: true }).eq('id', req.params.id);
    res.json({ ok: true });
    return;
  }
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

opsRouter.post('/notifications/read-all', async (req: AuthenticatedRequest, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    if (req.user!.role_name === 'Super Administrator') {
      await supa.from('notifications').update({ is_read: true }).neq('is_read', true);
    } else {
      await supa
        .from('notifications')
        .update({ is_read: true })
        .or(
          `recipient_user_id.eq.${postgrestQuote(req.user!.id)},recipient_role.eq.${postgrestQuote(req.user!.role_name)}`
        );
    }
    res.json({ ok: true });
    return;
  }
  db.prepare('UPDATE notifications SET is_read = 1').run();
  res.json({ ok: true });
});

opsRouter.get('/audit-logs', requirePermission('audit_trail', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data } = await supa
      .from('audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(400);
    res.json({ logs: data || [] });
    return;
  }

  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 400').all();
  res.json({ logs });
});

let settingsCache: {
  value: { settings: Record<string, string>; rows: Array<{ setting_key: string; setting_value: string; description: string | null }> };
  expiresAt: number;
} | null = null;

opsRouter.get('/settings', async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    if (settingsCache && settingsCache.expiresAt > Date.now()) {
      res.json(settingsCache.value);
      return;
    }
    const rows = await supaSelectAll<{
      setting_key: string;
      setting_value: string;
      description: string | null;
    }>(supa, 'system_settings', 'setting_key', true);
    const settings: Record<string, string> = {};
    for (const r of rows) settings[r.setting_key] = r.setting_value;
    const payload = { settings, rows };
    settingsCache = { value: payload, expiresAt: Date.now() + 30_000 };
    res.json(payload);
    return;
  }

  const rows = db.prepare('SELECT * FROM system_settings ORDER BY setting_key').all() as Array<{
    setting_key: string;
    setting_value: string;
    description: string | null;
  }>;
  const settings: Record<string, string> = {};
  for (const r of rows) settings[r.setting_key] = r.setting_value;
  res.json({ settings, rows });
});

opsRouter.put('/settings', requirePermission('settings', 'configure'), async (req: AuthenticatedRequest, res) => {
  const updates = (req.body?.settings || {}) as Record<string, string>;

  const supa = getSupabaseAdmin();
  if (supa) {
    const upsertRows = Object.entries(updates).map(([k, v]) => ({
      setting_key: k,
      setting_value: String(v),
      updated_by: req.user!.id,
      updated_at: nowIsoIst(),
    }));
    if (upsertRows.length > 0) {
      const { error } = await supa.from('system_settings').upsert(upsertRows, { onConflict: 'setting_key' });
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
    }
    await Promise.all([
      updates.outward_prefix
        ? supa.from('gate_pass_prefixes').update({ prefix: updates.outward_prefix }).eq('module', 'OUTWARD')
        : Promise.resolve(null),
      updates.inward_prefix
        ? supa.from('gate_pass_prefixes').update({ prefix: updates.inward_prefix }).eq('module', 'INWARD')
        : Promise.resolve(null),
      updates.transfer_prefix
        ? supa.from('gate_pass_prefixes').update({ prefix: updates.transfer_prefix }).eq('module', 'TRANSFER')
        : Promise.resolve(null),
      updates.repair_prefix
        ? supa.from('gate_pass_prefixes').update({ prefix: updates.repair_prefix }).eq('module', 'REPAIR')
        : Promise.resolve(null),
      supaWriteAuditLog(supa, {
        userId: req.user!.id,
        username: req.user!.username,
        action: 'SYSTEM_SETTINGS_UPDATED',
        module: 'System Settings',
        newValue: updates,
        ipAddress: req.ip,
      }),
    ]);
    settingsCache = null;
    invalidateFinancialYearCache();
    invalidateSupaLookupCache('system_settings');
    res.json({ message: 'System settings saved.' });
    return;
  }

  const upsert = db.prepare(
    `INSERT INTO system_settings (id, setting_key, setting_value, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  );

  db.exec('BEGIN');
  try {
    for (const [k, v] of Object.entries(updates)) {
      upsert.run(crypto.randomUUID(), k, String(v), req.user!.id, nowIsoIst());
    }
    if (updates.outward_prefix) {
      db.prepare("UPDATE gate_pass_prefixes SET prefix = ? WHERE module = 'OUTWARD'").run(updates.outward_prefix);
    }
    if (updates.inward_prefix) {
      db.prepare("UPDATE gate_pass_prefixes SET prefix = ? WHERE module = 'INWARD'").run(updates.inward_prefix);
    }
    if (updates.transfer_prefix) {
      db.prepare("UPDATE gate_pass_prefixes SET prefix = ? WHERE module = 'TRANSFER'").run(updates.transfer_prefix);
    }
    if (updates.repair_prefix) {
      db.prepare("UPDATE gate_pass_prefixes SET prefix = ? WHERE module = 'REPAIR'").run(updates.repair_prefix);
    }

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'SYSTEM_SETTINGS_UPDATED',
      module: 'System Settings',
      newValue: updates,
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save settings.' });
    return;
  }

  res.json({ message: 'System settings saved.' });
});
