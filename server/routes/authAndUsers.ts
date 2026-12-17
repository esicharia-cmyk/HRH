import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  hashPassword,
  loadUserWithPermissions,
  requireAuth,
  requirePermission,
  signToken,
  verifyPassword,
} from '../auth.ts';
import {
  db,
  nowIsoIst,
  seedOperationalHospitalData,
  toSqlVal,
  writeAuditLog,
} from '../db.ts';
import { getSupabaseAdmin, isSupabaseConfigured } from '../supabaseAdmin.ts';

export const authRouter = Router();

authRouter.get('/bootstrap-status', (_req, res) => {
  const row = db.prepare('SELECT COUNT(*) as cnt FROM profiles').get() as { cnt: number };
  res.json({
    initialized: row.cnt > 0,
    supabaseConnected: isSupabaseConfigured(),
  });
});

const bootstrapSchema = z.object({
  employee_id: z.string().trim().min(2).max(40),
  employee_name: z.string().trim().min(2).max(120),
  username: z.string().trim().min(3).max(60),
  email: z.string().trim().email(),
  mobile_number: z.string().trim().min(8).max(20),
  password: z.string().min(8).max(128),
  confirm_password: z.string().min(8).max(128),
});

authRouter.post('/bootstrap', (req, res) => {
  const existing = db.prepare('SELECT COUNT(*) as cnt FROM profiles').get() as { cnt: number };
  if (existing.cnt > 0) {
    res.status(409).json({ error: 'System already initialized. Please sign in with your credentials.' });
    return;
  }

  const parsed = bootstrapSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup fields.' });
    return;
  }

  const data = parsed.data;
  if (data.password !== data.confirm_password) {
    res.status(400).json({ error: 'Password and Confirm Password do not match.' });
    return;
  }

  const superRole = db.prepare("SELECT id, name FROM roles WHERE code = 'SUPER_ADMIN'").get() as
    | { id: string; name: string }
    | undefined;
  const admDept = db.prepare("SELECT id FROM departments WHERE code = 'ADM'").get() as { id: string } | undefined;
  const medSupDes = db.prepare("SELECT id FROM designations WHERE code = 'MED_SUP'").get() as
    | { id: string }
    | undefined;

  if (!superRole) {
    res.status(500).json({ error: 'System roles not initialized.' });
    return;
  }

  const userId = crypto.randomUUID();
  const passwordHash = hashPassword(data.password);

  db.exec('BEGIN');
  try {
    db.prepare(
      `INSERT INTO profiles (
        id, employee_id, employee_name, username, email, mobile_number,
        department_id, designation_id, role_id, password_hash,
        account_status, password_change_required, last_login_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active', 0, ?)`
    ).run(
      userId,
      data.employee_id,
      data.employee_name,
      data.username.toLowerCase(),
      data.email.toLowerCase(),
      data.mobile_number,
      admDept?.id ?? null,
      medSupDes?.id ?? null,
      superRole.id,
      passwordHash,
      nowIsoIst()
    );

    db.prepare(
      `INSERT OR IGNORE INTO employees (id, employee_id, name, department_id, designation_id, mobile_number, email, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Active')`
    ).run(
      crypto.randomUUID(),
      data.employee_id,
      data.employee_name,
      admDept?.id ?? null,
      medSupDes?.id ?? null,
      data.mobile_number,
      data.email.toLowerCase()
    );

    seedOperationalHospitalData(userId);
    writeAuditLog({
      userId,
      username: data.username.toLowerCase(),
      action: 'SUPER_ADMIN_BOOTSTRAP',
      module: 'Authentication',
      recordId: userId,
      newValue: { employee_id: data.employee_id, email: data.email.toLowerCase(), role: 'Super Administrator' },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Bootstrap failed.' });
    return;
  }

  const user = loadUserWithPermissions(userId)!;
  const token = signToken({
    userId: user.id,
    username: user.username,
    roleId: user.role_id,
    roleName: user.role_name,
  });

  res.status(201).json({ token, user });
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1),
  password: z.string().min(1),
});

authRouter.post('/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Username/Email and password are required.' });
    return;
  }
  const idLower = parsed.data.identifier.toLowerCase();

  const row = db
    .prepare(
      `SELECT id, username, password_hash, account_status, account_expiry_date
       FROM profiles
       WHERE lower(username) = ? OR lower(email) = ? OR lower(employee_id) = ?`
    )
    .get(idLower, idLower, idLower) as
    | {
        id: string;
        username: string;
        password_hash: string;
        account_status: string;
        account_expiry_date: string | null;
      }
    | undefined;

  if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
    db.prepare(
      'INSERT INTO login_history (id, user_id, username, status, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      crypto.randomUUID(),
      row?.id ?? null,
      idLower,
      'Failed',
      req.ip ?? null,
      req.headers['user-agent'] ?? null
    );
    res.status(401).json({ error: 'Invalid credentials. Please verify your username/email and password.' });
    return;
  }

  if (row.account_status !== 'Active') {
    res.status(403).json({ error: `Account is ${row.account_status}. Contact the Super Administrator.` });
    return;
  }

  if (row.account_expiry_date) {
    const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (row.account_expiry_date < todayIst) {
      res.status(403).json({ error: 'Your account validity period has expired.' });
      return;
    }
  }

  db.prepare('UPDATE profiles SET last_login_at = ?, updated_at = ? WHERE id = ?').run(
    nowIsoIst(),
    nowIsoIst(),
    row.id
  );
  db.prepare(
    'INSERT INTO login_history (id, user_id, username, status, ip_address, user_agent) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(
    crypto.randomUUID(),
    row.id,
    row.username,
    'Success',
    req.ip ?? null,
    req.headers['user-agent'] ?? null
  );

  const user = loadUserWithPermissions(row.id)!;
  const token = signToken({
    userId: user.id,
    username: user.username,
    roleId: user.role_id,
    roleName: user.role_name,
  });

  res.json({ token, user });
});

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user, supabaseConnected: isSupabaseConfigured() });
});

const changePassSchema = z.object({
  current_password: z.string().min(1),
  new_password: z.string().min(8).max(128),
  confirm_password: z.string().min(8).max(128),
});

authRouter.post('/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = changePassSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }
  const { current_password, new_password, confirm_password } = parsed.data;
  if (new_password !== confirm_password) {
    res.status(400).json({ error: 'New password and confirmation do not match.' });
    return;
  }

  const row = db.prepare('SELECT password_hash FROM profiles WHERE id = ?').get(req.user!.id) as
    | { password_hash: string }
    | undefined;
  if (!row || !verifyPassword(current_password, row.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }

  const newHash = hashPassword(new_password);
  db.prepare(
    'UPDATE profiles SET password_hash = ?, password_change_required = 0, updated_at = ? WHERE id = ?'
  ).run(newHash, nowIsoIst(), req.user!.id);

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'PASSWORD_CHANGED',
    module: 'Authentication',
    recordId: req.user!.id,
    ipAddress: req.ip,
  });

  const updated = loadUserWithPermissions(req.user!.id);
  res.json({ message: 'Password updated successfully.', user: updated });
});

// ============================================================================
// USER MANAGEMENT & RBAC ROUTES
// ============================================================================
export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.get('/', requirePermission('users', 'view'), (_req, res) => {
  const rows = db
    .prepare(
      `SELECT p.id, p.employee_id, p.employee_name, p.username, p.email, p.mobile_number,
              p.department_id, d.name AS department_name,
              p.designation_id, des.name AS designation_name,
              p.role_id, r.code AS role_code, r.name AS role_name,
              p.account_status, p.password_change_required, p.account_expiry_date,
              p.last_login_at, p.created_at, c.employee_name AS created_by_name
       FROM profiles p
       JOIN roles r ON r.id = p.role_id
       LEFT JOIN departments d ON d.id = p.department_id
       LEFT JOIN designations des ON des.id = p.designation_id
       LEFT JOIN profiles c ON c.id = p.created_by
       ORDER BY p.created_at DESC`
    )
    .all();
  res.json({ users: rows });
});

const createUserSchema = z.object({
  employee_id: z.string().trim().min(2).max(40),
  employee_name: z.string().trim().min(2).max(120),
  username: z.string().trim().min(3).max(60),
  email: z.string().trim().email(),
  mobile_number: z.string().trim().min(8).max(20),
  department_id: z.string().min(1),
  designation_id: z.string().optional().nullable(),
  role_id: z.string().min(1),
  initial_password: z.string().min(8).max(128),
  confirm_password: z.string().min(8).max(128),
  account_status: z.enum(['Active', 'Inactive']).default('Active'),
  password_change_required: z.boolean().default(true),
  account_expiry_date: z.string().optional().nullable(),
});

usersRouter.post('/', requirePermission('users', 'create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid user payload.' });
    return;
  }
  const d = parsed.data;
  if (d.initial_password !== d.confirm_password) {
    res.status(400).json({ error: 'Initial Password and Confirm Password do not match.' });
    return;
  }

  const dup = db
    .prepare('SELECT id FROM profiles WHERE lower(username) = ? OR lower(email) = ? OR lower(employee_id) = ?')
    .get(d.username.toLowerCase(), d.email.toLowerCase(), d.employee_id.toLowerCase());
  if (dup) {
    res.status(409).json({ error: 'Username, Email, or Employee ID already exists.' });
    return;
  }

  let userId: string = crypto.randomUUID();

  // Optional Supabase Auth Admin provisioning when SUPABASE_SERVICE_ROLE_KEY is configured
  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: supaUser, error: supaErr } = await supa.auth.admin.createUser({
      email: d.email.toLowerCase(),
      password: d.initial_password,
      email_confirm: true,
      user_metadata: {
        employee_id: d.employee_id,
        employee_name: d.employee_name,
        username: d.username.toLowerCase(),
      },
    });
    if (supaErr) {
      res.status(400).json({ error: `Supabase Auth Error: ${supaErr.message}` });
      return;
    }
    if (supaUser.user?.id) userId = supaUser.user.id;
  }

  const passwordHash = hashPassword(d.initial_password);

  db.prepare(
    `INSERT INTO profiles (
      id, employee_id, employee_name, username, email, mobile_number,
      department_id, designation_id, role_id, password_hash,
      account_status, password_change_required, account_expiry_date, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    userId,
    d.employee_id,
    d.employee_name,
    d.username.toLowerCase(),
    d.email.toLowerCase(),
    d.mobile_number,
    d.department_id,
    d.designation_id || null,
    d.role_id,
    passwordHash,
    d.account_status,
    d.password_change_required ? 1 : 0,
    d.account_expiry_date || null,
    req.user!.id
  );

  // Sync employee master if not present
  db.prepare(
    `INSERT OR IGNORE INTO employees (id, employee_id, name, department_id, designation_id, mobile_number, email, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'Active')`
  ).run(
    crypto.randomUUID(),
    d.employee_id,
    d.employee_name,
    d.department_id,
    d.designation_id || null,
    d.mobile_number,
    d.email.toLowerCase()
  );

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'USER_CREATED',
    module: 'User Management',
    recordId: userId,
    newValue: {
      employee_id: d.employee_id,
      username: d.username.toLowerCase(),
      email: d.email.toLowerCase(),
      role_id: d.role_id,
      department_id: d.department_id,
      password_change_required: d.password_change_required,
    },
    ipAddress: req.ip,
  });

  res.status(201).json({ id: userId, message: 'User account created successfully.' });
});

const updateUserSchema = z.object({
  employee_name: z.string().trim().min(2).max(120).optional(),
  mobile_number: z.string().trim().min(8).max(20).optional(),
  department_id: z.string().optional().nullable(),
  designation_id: z.string().optional().nullable(),
  role_id: z.string().optional(),
  account_status: z.enum(['Active', 'Inactive', 'Locked']).optional(),
  password_change_required: z.boolean().optional(),
  account_expiry_date: z.string().optional().nullable(),
});

usersRouter.patch('/:id', requirePermission('users', 'edit'), (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid update payload.' });
    return;
  }
  const d = parsed.data;

  db.prepare(
    `UPDATE profiles SET
      employee_name = COALESCE(?, employee_name),
      mobile_number = COALESCE(?, mobile_number),
      department_id = COALESCE(?, department_id),
      designation_id = COALESCE(?, designation_id),
      role_id = COALESCE(?, role_id),
      account_status = COALESCE(?, account_status),
      password_change_required = COALESCE(?, password_change_required),
      account_expiry_date = ?,
      updated_at = ?
    WHERE id = ?`
  ).run(
    d.employee_name ?? null,
    d.mobile_number ?? null,
    d.department_id ?? null,
    d.designation_id ?? null,
    d.role_id ?? null,
    d.account_status ?? null,
    d.password_change_required !== undefined ? (d.password_change_required ? 1 : 0) : null,
    toSqlVal(d.account_expiry_date !== undefined ? d.account_expiry_date : existing.account_expiry_date),
    nowIsoIst(),
    id
  );

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: d.role_id && d.role_id !== existing.role_id ? 'ROLE_CHANGED' : 'USER_UPDATED',
    module: 'User Management',
    recordId: id,
    previousValue: {
      role_id: existing.role_id,
      department_id: existing.department_id,
      account_status: existing.account_status,
    },
    newValue: d,
    ipAddress: req.ip,
  });

  res.json({ message: 'User profile updated.' });
});

const resetPassSchema = z.object({
  new_password: z.string().min(8).max(128),
  confirm_password: z.string().min(8).max(128),
  password_change_required: z.boolean().default(true),
});

usersRouter.post('/:id/reset-password', requirePermission('users', 'edit'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const parsed = resetPassSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  if (parsed.data.new_password !== parsed.data.confirm_password) {
    res.status(400).json({ error: 'Passwords do not match.' });
    return;
  }

  const target = db.prepare('SELECT id, username FROM profiles WHERE id = ?').get(id) as
    | { id: string; username: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    await supa.auth.admin.updateUserById(id, { password: parsed.data.new_password }).catch(() => null);
  }

  db.prepare(
    'UPDATE profiles SET password_hash = ?, password_change_required = ?, updated_at = ? WHERE id = ?'
  ).run(hashPassword(parsed.data.new_password), parsed.data.password_change_required ? 1 : 0, nowIsoIst(), id);

  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'PASSWORD_RESET_BY_ADMIN',
    module: 'User Management',
    recordId: id,
    newValue: { target_username: target.username, force_change: parsed.data.password_change_required },
    ipAddress: req.ip,
  });

  res.json({ message: `Password reset for ${target.username}.` });
});

usersRouter.get('/login-history', requirePermission('users', 'view'), (_req, res) => {
  const rows = db
    .prepare(
      `SELECT lh.*, p.employee_name
       FROM login_history lh
       LEFT JOIN profiles p ON p.id = lh.user_id
       ORDER BY lh.created_at DESC LIMIT 200`
    )
    .all();
  res.json({ history: rows });
});

usersRouter.get('/roles', requirePermission('users', 'view'), (_req, res) => {
  const roles = db.prepare('SELECT * FROM roles ORDER BY name').all();
  const perms = db.prepare('SELECT * FROM permissions ORDER BY module, action').all();
  const rolePerms = db.prepare('SELECT role_id, permission_id FROM role_permissions WHERE granted = 1').all();
  res.json({ roles, permissions: perms, rolePermissions: rolePerms });
});

usersRouter.put('/roles/:roleId/permissions', requirePermission('users', 'configure'), (req: AuthenticatedRequest, res) => {
  const { roleId } = req.params;
  const schema = z.object({ permissionIds: z.array(z.string()) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid permissions payload.' });
    return;
  }

  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM role_permissions WHERE role_id = ?').run(roleId);
    const ins = db.prepare('INSERT INTO role_permissions (id, role_id, permission_id, granted) VALUES (?, ?, ?, 1)');
    for (const pid of parsed.data.permissionIds) {
      ins.run(crypto.randomUUID(), roleId, pid);
    }
    writeAuditLog({
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ROLE_PERMISSIONS_UPDATED',
      module: 'Role Management',
      recordId: roleId,
      newValue: { permission_count: parsed.data.permissionIds.length },
      ipAddress: req.ip,
    });
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update permissions.' });
    return;
  }
  res.json({ message: 'Role permissions saved.' });
});
