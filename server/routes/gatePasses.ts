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

// ============================================================================
// OUTWARD GATE PASSES
// ============================================================================
gatePassesRouter.get('/outward', requirePermission('outward', 'view'), (_req, res) => {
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
              COALESCE(SUM(oi.quantity_returned), 0) AS total_returned,
              COALESCE(SUM(oi.quantity_outward - oi.quantity_returned), 0) AS total_pending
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
    const pending = Number(pass.total_pending || 0);
    const returned = Number(pass.total_returned || 0);
    const outward = Number(pass.total_outward || 0);
    const expected = pass.expected_return_date ? String(pass.expected_return_date) : null;

    let trackerStatus = String(pass.return_status);
    if (pass.approval_status === 'Pending Approval' || pass.approval_status === 'In Review' || pass.approval_status === 'Approved') {
      trackerStatus = 'Approval Pending';
    } else if (pass.approval_status === 'Rejected') {
      trackerStatus = 'Rejected';
    } else if (pending <= 0 && outward > 0) {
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
      computed_status: trackerStatus,
      days_overdue: expected && expected < today && pending > 0 ? computeDaysOutstanding(String(pass.outward_date), expected, pending) : 0,
    };
  });

  res.json({ passes: enriched });
});

gatePassesRouter.get('/outward/:id', requirePermission('outward', 'view'), (req, res) => {
  const { id } = req.params;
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
    .get(id);

  if (!pass) {
    res.status(404).json({ error: 'Outward gate pass not found.' });
    return;
  }

  const items = db
    .prepare(
      `SELECT oi.*, (oi.quantity_outward - oi.quantity_returned) AS quantity_pending,
              ac.name AS category_name
       FROM outward_gate_pass_items oi
       LEFT JOIN asset_categories ac ON ac.id = oi.asset_category_id
       WHERE oi.outward_pass_id = ?`
    )
    .all(id);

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

  res.json({ pass, items, approvals, linkedInwards });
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
  items: z
    .array(
      z.object({
        asset_id: z.string().optional().nullable(),
        asset_category_id: z.string().optional().nullable(),
        asset_code: z.string().optional().nullable(),
        asset_name: z.string().min(1),
        serial_number: z.string().optional().nullable(),
        quantity_outward: z.coerce.number().positive(),
        condition_before_outward: z.string().optional().nullable(),
        remarks: z.string().optional().nullable(),
      })
    )
    .min(1),
});

gatePassesRouter.post('/outward', requirePermission('outward', 'create'), (req: AuthenticatedRequest, res) => {
  const parsed = createOutwardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid outward gate pass request.' });
    return;
  }
  const d = parsed.data;

  const passId = crypto.randomUUID();
  const passNumber = generateDocumentNumber('OUTWARD');
  const reqCount = db.prepare('SELECT COUNT(*) as cnt FROM outward_gate_passes').get() as { cnt: number };
  const requestNumber = `REQ-OUT-${String(reqCount.cnt + 1).padStart(4, '0')}`;

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO outward_gate_passes (
        id, pass_number, request_number, request_date, outward_date,
        requesting_department_id, requested_by, vendor_id, destination_name,
        destination_address, contact_person, mobile_number, purpose_id,
        expected_return_date, vehicle_number, challan_number, remarks,
        approval_status, current_approval_step, return_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Approval', 1, 'Approval Pending')`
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
      d.expected_return_date || null,
      d.vehicle_number || null,
      d.challan_number || null,
      d.remarks || null
    );

    const itemStmt = db.prepare(
      `INSERT INTO outward_gate_pass_items (
        id, outward_pass_id, asset_id, asset_category_id, asset_code, asset_name,
        serial_number, quantity_outward, quantity_returned, condition_before_outward, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
    );

    for (const item of d.items) {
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
        item.remarks || null
      );
    }

    // Load Active Outward Workflow Steps dynamically
    const steps = db
      .prepare(
        `SELECT s.sequence_number, r.name AS role_name
         FROM approval_workflows w
         JOIN approval_steps s ON s.workflow_id = w.id
         JOIN roles r ON r.id = s.approver_role_id
         WHERE w.movement_type = 'Outward' AND w.is_active = 1 AND s.is_active = 1
         ORDER BY s.sequence_number ASC`
      )
      .all() as Array<{ sequence_number: number; role_name: string }>;

    const approvalSteps =
      steps.length > 0
        ? steps.filter((s) => s.role_name !== 'Security Gate Operator')
        : [
            { sequence_number: 1, role_name: 'Department HOD' },
            { sequence_number: 2, role_name: 'Biomedical Department' },
            { sequence_number: 3, role_name: 'Administration Department' },
            { sequence_number: 4, role_name: 'Security Supervisor' },
          ];

    const appStmt = db.prepare(
      `INSERT INTO approval_transactions (id, module, record_id, step_sequence, approver_role_name, decision)
       VALUES (?, 'outward_gate_passes', ?, ?, ?, 'Pending')`
    );
    for (const st of approvalSteps) {
      appStmt.run(crypto.randomUUID(), passId, st.sequence_number, st.role_name);
    }

    createNotification({
      recipientRole: approvalSteps[0]?.role_name || 'Department HOD',
      type: 'Approval Alert',
      title: `New Outward Request: ${passNumber}`,
      message: `${req.user!.employee_name} requested outward movement for ${d.items.length} line item(s) to ${d.destination_name}.`,
      module: 'approvals',
      recordId: passId,
    });

    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'OUTWARD_PASS_CREATED',
      module: 'Outward Gate Pass',
      recordId: passId,
      newValue: { pass_number: passNumber, destination: d.destination_name, item_count: d.items.length },
      ipAddress: req.ip,
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to create outward gate pass.' });
    return;
  }

  res.status(201).json({ id: passId, pass_number: passNumber, request_number: requestNumber });
});

// Security Gate Outward Verification (Cannot modify approved quantities)
const secVerifySchema = z.object({
  vehicle_number: z.string().trim().min(2),
  driver_name: z.string().trim().min(2),
  driver_mobile: z.string().optional().nullable(),
  security_remarks: z.string().optional().nullable(),
});

gatePassesRouter.post(
  '/outward/:id/security-verify',
  requirePermission('security_gate', 'verify'),
  (req: AuthenticatedRequest, res) => {
    const { id } = req.params;
    const parsed = secVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Vehicle number and Driver name are required for gate dispatch.' });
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

    const outStatus = db.prepare("SELECT id FROM asset_statuses WHERE code='OUT'").get() as { id: string } | undefined;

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
             return_status = 'Outward Active',
             updated_at = ?
         WHERE id = ?`
      ).run(
        req.user!.id,
        nowIsoIst(),
        nowIsoIst(),
        parsed.data.vehicle_number,
        parsed.data.driver_name,
        parsed.data.driver_mobile || null,
        parsed.data.security_remarks || 'Physically verified at hospital security gate',
        nowIsoIst(),
        id
      );

      if (outStatus) {
        const items = db
          .prepare('SELECT asset_id FROM outward_gate_pass_items WHERE outward_pass_id = ? AND asset_id IS NOT NULL')
          .all(id) as Array<{ asset_id: string }>;
        for (const it of items) {
          db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?').run(
            outStatus.id,
            nowIsoIst(),
            it.asset_id
          );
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
        newValue: parsed.data,
        ipAddress: req.ip,
      });
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      res.status(500).json({ error: err instanceof Error ? err.message : 'Verification failed.' });
      return;
    }

    res.json({ message: `Outward pass ${pass.pass_number} physically verified and dispatched.` });
  }
);

// ============================================================================
// INWARD GATE PASSES & PARTIAL RETURN RECONCILIATION (§9)
// ============================================================================
gatePassesRouter.get('/inward', requirePermission('inward', 'view'), (_req, res) => {
  const passes = db
    .prepare(
      `SELECT igp.*,
              it.name AS inward_type_name,
              v.name AS vendor_name,
              d.name AS department_name,
              l.name AS location_name,
              p.employee_name AS received_by_name,
              sp.employee_name AS security_verified_by_name,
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
       LEFT JOIN outward_gate_passes ogp ON ogp.id = igp.reference_outward_pass_id
       LEFT JOIN inward_gate_pass_items ii ON ii.inward_pass_id = igp.id
       GROUP BY igp.id
       ORDER BY igp.created_at DESC`
    )
    .all();

  res.json({ passes });
});

gatePassesRouter.get('/inward/:id', requirePermission('inward', 'view'), (req, res) => {
  const pass = db
    .prepare(
      `SELECT igp.*,
              it.name AS inward_type_name,
              v.name AS vendor_name,
              d.name AS department_name,
              l.name AS location_name,
              p.employee_name AS received_by_name,
              sp.employee_name AS security_verified_by_name,
              ogp.pass_number AS reference_outward_pass_number
       FROM inward_gate_passes igp
       LEFT JOIN inward_types it ON it.id = igp.inward_type_id
       LEFT JOIN vendors v ON v.id = igp.vendor_id
       LEFT JOIN departments d ON d.id = igp.receiving_department_id
       LEFT JOIN locations l ON l.id = igp.receiving_location_id
       LEFT JOIN profiles p ON p.id = igp.received_by
       LEFT JOIN profiles sp ON sp.id = igp.security_verified_by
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

  res.json({ pass, items });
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

gatePassesRouter.post('/inward', requirePermission('inward', 'create'), (req: AuthenticatedRequest, res) => {
  const parsed = createInwardSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid inward gate pass.' });
    return;
  }
  const d = parsed.data;

  // Validate received = accepted + rejected
  for (const item of d.items) {
    if (item.quantity_accepted + item.quantity_rejected > item.quantity_received) {
      res.status(400).json({
        error: `Accepted (${item.quantity_accepted}) + Rejected (${item.quantity_rejected}) cannot exceed Received (${item.quantity_received}) for '${item.asset_name}'.`,
      });
      return;
    }
  }

  const inwardId = crypto.randomUUID();
  const passNumber = generateDocumentNumber('INWARD');
  const inDate = d.inward_date || todayDateIst();
  const inTime = d.inward_time || currentTimeIst();

  db.exec('BEGIN IMMEDIATE');
  try {
    if (d.reference_outward_pass_id) {
      const refOut = db
        .prepare('SELECT id, pass_number, approval_status FROM outward_gate_passes WHERE id = ?')
        .get(d.reference_outward_pass_id) as
        | { id: string; pass_number: string; approval_status: string }
        | undefined;
      if (!refOut) {
        throw new Error('Referenced Outward Gate Pass not found.');
      }
      if (refOut.approval_status !== 'Approved & Dispatched') {
        throw new Error(
          `Outward Gate Pass ${refOut.pass_number} has status '${refOut.approval_status}'. Only physically dispatched outward passes can be reconciled.`
        );
      }
    }

    db.prepare(
      `INSERT INTO inward_gate_passes (
        id, pass_number, inward_date, inward_time, inward_type_id, vendor_id,
        contact_details, challan_number, invoice_number, reference_outward_pass_id,
        receiving_department_id, receiving_location_id, received_by,
        security_verified_by, security_verified_at, vehicle_number, driver_name, remarks, approval_status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Verified & Accepted')`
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
      req.user!.id,
      nowIsoIst(),
      d.vehicle_number || null,
      d.driver_name || null,
      d.remarks || null
    );

    const itemIns = db.prepare(
      `INSERT INTO inward_gate_pass_items (
        id, inward_pass_id, outward_item_id, asset_id, asset_name, serial_number,
        quantity_received, quantity_accepted, quantity_rejected, condition_on_return, remarks
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );

    let returnTxnId: string | null = null;
    if (d.reference_outward_pass_id) {
      returnTxnId = crypto.randomUUID();
      db.prepare(
        'INSERT INTO asset_return_transactions (id, outward_pass_id, inward_pass_id, return_date, recorded_by, remarks) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(returnTxnId, d.reference_outward_pass_id, inwardId, inDate, req.user!.id, d.remarks || null);
    }

    for (const item of d.items) {
      let resolvedAssetId = item.asset_id || null;

      if (item.outward_item_id) {
        const outItem = db
          .prepare('SELECT id, outward_pass_id, asset_id, asset_name, quantity_outward, quantity_returned FROM outward_gate_pass_items WHERE id = ?')
          .get(item.outward_item_id) as
          | {
              id: string;
              outward_pass_id: string;
              asset_id: string | null;
              asset_name: string;
              quantity_outward: number;
              quantity_returned: number;
            }
          | undefined;

        if (!outItem) {
          throw new Error(`Referenced outward line item not found for '${item.asset_name}'.`);
        }

        const pendingBalance = outItem.quantity_outward - outItem.quantity_returned;
        if (item.quantity_accepted > pendingBalance) {
          throw new Error(
            `Excess return blocked for '${outItem.asset_name}': Accepted quantity (${item.quantity_accepted}) exceeds pending return balance (${pendingBalance}).`
          );
        }

        resolvedAssetId = resolvedAssetId || outItem.asset_id;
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

    // Recompute Outward Return Status & Asset Statuses
    if (d.reference_outward_pass_id) {
      const totals = db
        .prepare(
          `SELECT COALESCE(SUM(quantity_outward), 0) AS total_outward,
                  COALESCE(SUM(quantity_returned), 0) AS total_returned
           FROM outward_gate_pass_items WHERE outward_pass_id = ?`
        )
        .get(d.reference_outward_pass_id) as { total_outward: number; total_returned: number };

      const outPass = db
        .prepare('SELECT pass_number, expected_return_date, requested_by FROM outward_gate_passes WHERE id = ?')
        .get(d.reference_outward_pass_id) as {
        pass_number: string;
        expected_return_date: string | null;
        requested_by: string;
      };

      const pending = totals.total_outward - totals.total_returned;
      const today = todayDateIst();
      let newReturnStatus = 'Partially Returned';
      if (pending <= 0) {
        newReturnStatus = 'Fully Returned';
      } else if (outPass.expected_return_date && outPass.expected_return_date < today) {
        newReturnStatus = 'Overdue';
      }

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
            .prepare('SELECT asset_id FROM outward_gate_pass_items WHERE outward_pass_id = ? AND asset_id IS NOT NULL')
            .all(d.reference_outward_pass_id) as Array<{ asset_id: string }>;
          for (const oi of outItems) {
            db.prepare('UPDATE assets SET status_id = ?, updated_at = ? WHERE id = ?').run(
              activeStatus.id,
              nowIsoIst(),
              oi.asset_id
            );
          }
        }
        // Automatically close linked repairs if any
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

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(400).json({ error: err instanceof Error ? err.message : 'Inward receipt failed.' });
    return;
  }

  res.status(201).json({ id: inwardId, pass_number: passNumber });
});

// ============================================================================
// PARTIAL RETURN TRACKER (§9)
// ============================================================================
gatePassesRouter.get('/returns/tracker', requirePermission('returns', 'view'), (_req, res) => {
  const rows = db
    .prepare(
      `SELECT ogp.id AS outward_pass_id,
              ogp.pass_number AS outward_pass_number,
              ogp.outward_date,
              ogp.expected_return_date,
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
       JOIN outward_gate_pass_items oi ON oi.outward_pass_id = ogp.id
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
    const pendingReturn = Number(r.pending_return || 0);
    const expected = r.expected_return_date ? String(r.expected_return_date) : null;
    const appStatus = String(r.approval_status);

    let statusColor: 'green' | 'yellow' | 'red' | 'blue' = 'blue';
    let statusLabel = 'Approval Pending';

    if (appStatus !== 'Approved & Dispatched') {
      statusColor = 'blue';
      statusLabel = appStatus === 'Rejected' ? 'Rejected' : 'Approval Pending';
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
