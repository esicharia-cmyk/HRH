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

opsRouter.get('/approvals/queue', requirePermission('approvals', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: queuePassesRows }, { data: historyTxnsRows }, depts, profiles, purposes] = await Promise.all([
      supa
        .from('outward_gate_passes')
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
    ]);

    const queuePasses = (queuePassesRows || []) as Array<Record<string, unknown>>;
    const historyTxns = (historyTxnsRows || []) as Array<Record<string, unknown>>;
    const queueIds = queuePasses.map((o) => String(o.id));
    const historyPassIds = [...new Set(historyTxns.map((at) => String(at.record_id)).filter(Boolean))];

    const [itemsRes, queueTxnsRes, historyPassesRes] = await Promise.all([
      queueIds.length > 0
        ? supa
            .from('outward_gate_pass_items')
            .select('outward_pass_id, quantity_outward')
            .in('outward_pass_id', queueIds)
        : Promise.resolve({ data: [] }),
      queueIds.length > 0
        ? supa
            .from('approval_transactions')
            .select('*')
            .eq('module', 'outward_gate_passes')
            .in('record_id', queueIds)
            .order('step_sequence', { ascending: true })
        : Promise.resolve({ data: [] }),
      historyPassIds.length > 0
        ? supa.from('outward_gate_passes').select('id, pass_number').in('id', historyPassIds)
        : Promise.resolve({ data: [] }),
    ]);

    const items = (itemsRes.data || []) as Array<Record<string, unknown>>;
    const queueTxns = (queueTxnsRes.data || []) as Array<Record<string, unknown>>;
    const historyPasses = (historyPassesRes.data || []) as Array<Record<string, unknown>>;

    const dM = indexBy(depts);
    const pM = indexBy(profiles);
    const opM = indexBy(purposes);
    const passM = indexBy(historyPasses);

    const qtyByPass = new Map<string, number>();
    for (const i of items) {
      const pid = String(i.outward_pass_id);
      qtyByPass.set(pid, (qtyByPass.get(pid) || 0) + Number(i.quantity_outward || 0));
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

    const queue = queuePasses.map((o) => ({
      ...o,
      department_name: dM.get(String(o.requesting_department_id))?.name ?? null,
      requested_by_name: pM.get(String(o.requested_by))?.employee_name ?? null,
      purpose_name: opM.get(String(o.purpose_id))?.name ?? null,
      total_qty: qtyByPass.get(String(o.id)) || 0,
      steps: stepsByPass.get(String(o.id)) || [],
    }));

    const history = historyTxns.map((at) => ({
      ...at,
      approver_name: at.approver_id ? pM.get(String(at.approver_id))?.employee_name ?? null : null,
      pass_number: passM.get(String(at.record_id))?.pass_number ?? null,
    }));

    res.json({ queue, history });
    return;
  }

  const outwardPending = db
    .prepare(
      `SELECT ogp.*, d.name AS department_name, p.employee_name AS requested_by_name,
              op.name AS purpose_name,
              (SELECT COALESCE(SUM(quantity_outward), 0) FROM outward_gate_pass_items WHERE outward_pass_id = ogp.id) AS total_qty
       FROM outward_gate_passes ogp
       LEFT JOIN departments d ON d.id = ogp.requesting_department_id
       LEFT JOIN profiles p ON p.id = ogp.requested_by
       LEFT JOIN outward_purposes op ON op.id = ogp.purpose_id
       WHERE ogp.approval_status IN ('Pending Approval', 'In Review')
       ORDER BY ogp.created_at DESC`
    )
    .all() as Array<Record<string, unknown>>;

  const steps = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       WHERE at.module = 'outward_gate_passes'
       ORDER BY at.step_sequence ASC`
    )
    .all() as Array<Record<string, unknown>>;

  const history = db
    .prepare(
      `SELECT at.*, p.employee_name AS approver_name, ogp.pass_number
       FROM approval_transactions at
       LEFT JOIN profiles p ON p.id = at.approver_id
       LEFT JOIN outward_gate_passes ogp ON ogp.id = at.record_id
       WHERE at.decision != 'Pending'
       ORDER BY at.decided_at DESC LIMIT 100`
    )
    .all();

  const queue = outwardPending.map((o) => ({
    ...o,
    steps: steps.filter((s) => s.record_id === o.id),
  }));

  res.json({ queue, history });
});

opsRouter.post('/approvals/decide', requirePermission('approvals', 'approve'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    module: z.enum(['outward_gate_passes']),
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
    const { data: pass } = await supa.from('outward_gate_passes').select('*').eq('id', d.record_id).maybeSingle();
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

    const { error: stepErr } = await supa
      .from('approval_transactions')
      .update({
        decision: d.decision,
        approver_id: req.user!.id,
        remarks: d.remarks || null,
        decided_at: nowIsoIst(),
      })
      .eq('id', currentStep.id);
    if (stepErr) {
      res.status(400).json({ error: stepErr.message });
      return;
    }

    if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
      await Promise.all([
        supa
          .from('outward_gate_passes')
          .update({
            approval_status: d.decision,
            return_status: d.decision === 'Rejected' ? 'Rejected' : 'Approval Pending',
            updated_at: nowIsoIst(),
          })
          .eq('id', d.record_id),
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
    } else {
      const remainingCount = pendingSteps.length - 1;
      if (remainingCount === 0) {
        const patch: Record<string, unknown> = {
          approval_status: 'Approved',
          approved_by: req.user!.id,
          updated_at: nowIsoIst(),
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
            action: `OUTWARD_${d.decision.toUpperCase().replace(' ', '_')}`,
            module: 'Approval Management',
            recordId: d.record_id,
            newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
            ipAddress: req.ip,
          }),
        ]);
      } else {
        const nextStep = pendingSteps[1];
        const patch: Record<string, unknown> = {
          approval_status: 'In Review',
          updated_at: nowIsoIst(),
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
            action: `OUTWARD_${d.decision.toUpperCase().replace(' ', '_')}`,
            module: 'Approval Management',
            recordId: d.record_id,
            newValue: { step: currentStep.step_sequence, role: currentStep.approver_role_name, remarks: d.remarks },
            ipAddress: req.ip,
          }),
        ]);
      }
    }

    invalidateDashboardCache();
    res.json({ message: `Request ${d.decision.toLowerCase()} successfully.` });
    return;
  }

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

  db.exec('BEGIN');
  try {
    db.prepare(
      `UPDATE approval_transactions
       SET decision = ?, approver_id = ?, remarks = ?, decided_at = ?
       WHERE id = ?`
    ).run(d.decision, req.user!.id, d.remarks || null, nowIsoIst(), String(currentStep.id));

    if (d.decision === 'Rejected' || d.decision === 'Sent Back') {
      db.prepare(
        `UPDATE outward_gate_passes
         SET approval_status = ?, return_status = ?, updated_at = ?
         WHERE id = ?`
      ).run(d.decision, d.decision === 'Rejected' ? 'Rejected' : 'Approval Pending', nowIsoIst(), d.record_id);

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
        db.prepare(
          `UPDATE outward_gate_passes
           SET approval_status = 'Approved', approved_by = ?, current_approval_step = ?, updated_at = ?
           WHERE id = ?`
        ).run(req.user!.id, Number(currentStep.step_sequence), nowIsoIst(), d.record_id);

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
        db.prepare(
          `UPDATE outward_gate_passes
           SET approval_status = 'In Review', current_approval_step = ?, updated_at = ?
           WHERE id = ?`
        ).run(Number(nextStep.step_sequence), nowIsoIst(), d.record_id);

        createNotification({
          recipientRole: String(nextStep.approver_role_name),
          type: 'Approval Alert',
          title: `Next Approval Level: ${pass.pass_number}`,
          message: `Step ${nextStep.step_sequence} (${nextStep.approver_role_name}) pending for ${pass.pass_number}.`,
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
      supa.from('outward_gate_pass_items').select('outward_pass_id, quantity_outward, quantity_returned'),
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

    const dispatchedItems = outItems.filter(
      (oi) => passById.get(String(oi.outward_pass_id))?.approval_status === 'Approved & Dispatched'
    );
    const totalOutward = dispatchedItems.reduce((s, oi) => s + Number(oi.quantity_outward || 0), 0);
    const pendingReturnQty = dispatchedItems.reduce(
      (s, oi) => s + Math.max(0, Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0)),
      0
    );
    const overdueReturnQty = dispatchedItems.reduce((s, oi) => {
      const p = passById.get(String(oi.outward_pass_id));
      const pend = Number(oi.quantity_outward || 0) - Number(oi.quantity_returned || 0);
      if (p?.expected_return_date && String(p.expected_return_date) < today && pend > 0) {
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
    for (const oi of dispatchedItems) {
      const p = passById.get(String(oi.outward_pass_id));
      const vName = p?.vendor_id
        ? String(vendorById.get(String(p.vendor_id))?.name || p.destination_name)
        : String(p?.destination_name || 'Vendor');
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
        "SELECT COALESCE(SUM(oi.quantity_outward), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched'"
      )
      .get() as { c: number }
  ).c;

  const pendingReturnQty = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched'"
      )
      .get() as { c: number }
  ).c;

  const overdueReturnQty = (
    db
      .prepare(
        "SELECT COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) as c FROM outward_gate_pass_items oi JOIN outward_gate_passes ogp ON ogp.id=oi.outward_pass_id WHERE ogp.approval_status='Approved & Dispatched' AND ogp.expected_return_date IS NOT NULL AND ogp.expected_return_date < ? AND (oi.quantity_outward - oi.quantity_returned) > 0"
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
      `SELECT COALESCE(v.name, ogp.destination_name) AS name,
              COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) AS pending_qty
       FROM outward_gate_passes ogp
       JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
       LEFT JOIN vendors v ON v.id = ogp.vendor_id
       WHERE ogp.approval_status = 'Approved & Dispatched'
       GROUP BY COALESCE(v.name, ogp.destination_name)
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
// 26 COMPREHENSIVE REPORTS (§15)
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
            if (reportKey === 'lost-scrapped-assets' && !['LOST', 'SCR', 'DSP'].includes(sCode)) return false;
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
          .select('id, pass_number, inward_date, inward_type_id, vendor_id, receiving_department_id, reference_outward_pass_id, received_by')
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
        if (reportKey === 'pending-return' || reportKey === 'vendor-outstanding') {
          outQ = outQ.eq('approval_status', 'Approved & Dispatched');
        } else if (reportKey === 'overdue-assets') {
          outQ = outQ.eq('approval_status', 'Approved & Dispatched').lt('expected_return_date', today);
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
                .select('outward_pass_id, asset_name, serial_number, quantity_outward, quantity_returned')
                .in('outward_pass_id', outPassIds)
            : { data: [] };
        const outItems = (outItemsRes.data || []) as Array<Record<string, unknown>>;

        const pM = indexBy(outPasses);
        const dM = indexBy(depts);
        const vM = indexBy(vendors);
        const opM = indexBy(purposes);
        const profM = indexBy(profiles);

        rows = outItems
          .map((oi) => {
            const ogp = pM.get(String(oi.outward_pass_id));
            if (!ogp) return null;

            const qOut = Number(oi.quantity_outward || 0);
            const qRet = Number(oi.quantity_returned || 0);
            const pend = qOut - qRet;

            if ((reportKey === 'pending-return' || reportKey === 'vendor-outstanding') && pend <= 0) return null;
            if (reportKey === 'partial-return' && !(qRet > 0 && pend > 0)) return null;
            if (reportKey === 'overdue-assets' && pend <= 0) return null;

            return {
              pass_number: ogp.pass_number,
              outward_date: ogp.outward_date,
              expected_return_date: ogp.expected_return_date,
              department: dM.get(String(ogp.requesting_department_id))?.name ?? null,
              vendor_destination: ogp.vendor_id
                ? vM.get(String(ogp.vendor_id))?.name ?? ogp.destination_name
                : ogp.destination_name,
              purpose: opM.get(String(ogp.purpose_id))?.name ?? null,
              asset_name: oi.asset_name,
              serial_number: oi.serial_number,
              quantity_outward: qOut,
              quantity_returned: qRet,
              pending_return: pend,
              approval_status: ogp.approval_status,
              return_status: ogp.return_status,
              vehicle_number: ogp.vehicle_number,
              security_verified_by: ogp.security_verified_by
                ? profM.get(String(ogp.security_verified_by))?.employee_name ?? null
                : null,
            };
          })
          .filter(Boolean);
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
          supa.from('outward_gate_pass_items').select('outward_pass_id, quantity_outward, quantity_returned'),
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
      if (reportKey === 'lost-scrapped-assets') where.push("st.code IN ('LOST','SCR','DSP')");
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
                  ii.condition_on_return, p.employee_name AS received_by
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
      if (vendorId) { where.push('ogp.vendor_id = ?'); params.push(vendorId); }
      if (status) { where.push('ogp.return_status = ?'); params.push(status); }

      if (reportKey === 'pending-return' || reportKey === 'vendor-outstanding') {
        where.push("ogp.approval_status = 'Approved & Dispatched' AND (oi.quantity_outward - oi.quantity_returned) > 0");
      }
      if (reportKey === 'partial-return') {
        where.push('oi.quantity_returned > 0 AND (oi.quantity_outward - oi.quantity_returned) > 0');
      }
      if (reportKey === 'overdue-assets') {
        where.push(`ogp.approval_status = 'Approved & Dispatched' AND ogp.expected_return_date < '${today}' AND (oi.quantity_outward - oi.quantity_returned) > 0`);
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
          `SELECT ogp.pass_number, ogp.outward_date, ogp.expected_return_date,
                  d.name AS department, COALESCE(v.name, ogp.destination_name) AS vendor_destination,
                  op.name AS purpose, oi.asset_name, oi.serial_number,
                  oi.quantity_outward, oi.quantity_returned,
                  (oi.quantity_outward - oi.quantity_returned) AS pending_return,
                  ogp.approval_status, ogp.return_status,
                  ogp.vehicle_number, sp.employee_name AS security_verified_by
           FROM outward_gate_passes ogp
           JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
           LEFT JOIN departments d ON d.id = ogp.requesting_department_id
           LEFT JOIN vendors v ON v.id = ogp.vendor_id
           LEFT JOIN outward_purposes op ON op.id = ogp.purpose_id
           LEFT JOIN profiles sp ON sp.id = ogp.security_verified_by
           WHERE ${where.join(' AND ')}
           ORDER BY ogp.outward_date DESC`
        )
        .all(...params);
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
                   WHERE ogp.vendor_id = v.id AND ogp.approval_status = 'Approved & Dispatched') AS pending_returns,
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
