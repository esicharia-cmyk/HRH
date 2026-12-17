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

export const opsRouter = Router();
opsRouter.use(requireAuth);

// ============================================================================
// APPROVAL WORKFLOWS & MULTI-LEVEL APPROVALS (§10)
// ============================================================================
opsRouter.get('/workflows', requirePermission('masters', 'view'), (_req, res) => {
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

opsRouter.post('/workflows', requirePermission('masters', 'configure'), (req: AuthenticatedRequest, res) => {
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

opsRouter.get('/approvals/queue', requirePermission('approvals', 'view'), (_req, res) => {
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

opsRouter.post('/approvals/decide', requirePermission('approvals', 'approve'), (req: AuthenticatedRequest, res) => {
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

  const pass = db.prepare('SELECT * FROM outward_gate_passes WHERE id = ?').get(d.record_id) as
    | Record<string, unknown>
    | undefined;
  if (!pass) {
    res.status(404).json({ error: 'Outward request not found.' });
    return;
  }

  // STRICT SELF-APPROVAL PREVENTION (§4.3 & §22)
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

  // Role check (Super Admin and Hospital Admin can adjudicate any step; others match their role)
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
opsRouter.get('/repairs', requirePermission('repairs', 'view'), (_req, res) => {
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

opsRouter.post('/repairs', requirePermission('repairs', 'create'), (req: AuthenticatedRequest, res) => {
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

opsRouter.patch('/repairs/:id', requirePermission('repairs', 'edit'), (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM repair_requests WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Repair request not found.' });
    return;
  }

  const body = req.body as Record<string, unknown>;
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
opsRouter.get('/transfers', requirePermission('transfers', 'view'), (_req, res) => {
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

opsRouter.post('/transfers', requirePermission('transfers', 'create'), (req: AuthenticatedRequest, res) => {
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
  const firstAsset = db
    .prepare('SELECT current_department_id, current_location_id FROM assets WHERE id = ?')
    .get(d.asset_ids[0]) as { current_department_id: string; current_location_id: string | null } | undefined;
  if (!firstAsset) {
    res.status(404).json({ error: 'Selected asset not found.' });
    return;
  }

  const transferId = crypto.randomUUID();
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

opsRouter.post('/transfers/:id/approve', requirePermission('transfers', 'approve'), (req: AuthenticatedRequest, res) => {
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

opsRouter.post('/transfers/:id/acknowledge', requirePermission('transfers', 'view'), (req: AuthenticatedRequest, res) => {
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

    // Update asset's department & location ONLY after acknowledgement (§12)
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
opsRouter.get('/dashboard/summary', requirePermission('dashboard', 'view'), (_req, res) => {
  const today = todayDateIst();
  const monthStart = today.slice(0, 7) + '-01';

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

  // Monthly Inward vs Outward (derived from actual pass dates)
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
opsRouter.get('/reports/:reportKey', requirePermission('reports', 'view'), (req, res) => {
  const { reportKey } = req.params;
  const { fromDate = '', toDate = '', departmentId = '', vendorId = '', categoryId = '', status = '' } =
    req.query as Record<string, string>;

  const today = todayDateIst();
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

opsRouter.post('/reports/export-audit', (req: AuthenticatedRequest, res) => {
  const { reportKey, format } = (req.body || {}) as { reportKey?: string; format?: string };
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
opsRouter.get('/notifications', (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT * FROM notifications
       WHERE recipient_user_id = ? OR recipient_role = ? OR ? = 'Super Administrator'
       ORDER BY created_at DESC LIMIT 100`
    )
    .all(req.user!.id, req.user!.role_name, req.user!.role_name);
  res.json({ notifications: rows });
});

opsRouter.patch('/notifications/:id/read', (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

opsRouter.post('/notifications/read-all', (_req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1').run();
  res.json({ ok: true });
});

opsRouter.get('/audit-logs', requirePermission('audit_trail', 'view'), (_req, res) => {
  const logs = db.prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 400').all();
  res.json({ logs });
});

opsRouter.get('/settings', (_req, res) => {
  const rows = db.prepare('SELECT * FROM system_settings ORDER BY setting_key').all() as Array<{
    setting_key: string;
    setting_value: string;
    description: string | null;
  }>;
  const settings: Record<string, string> = {};
  for (const r of rows) settings[r.setting_key] = r.setting_value;
  res.json({ settings, rows });
});

opsRouter.put('/settings', requirePermission('settings', 'configure'), (req: AuthenticatedRequest, res) => {
  const updates = (req.body?.settings || {}) as Record<string, string>;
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
