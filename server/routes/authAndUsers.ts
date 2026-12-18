import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  hashPassword,
  invalidateRbacCache,
  invalidateUserAuthCache,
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
import {
  indexBy,
  invalidateSupaLookupCache,
  postgrestQuote,
  supaCachedSelect,
  supaEnsureBaseSeeds,
  supaSeedOperationalHospitalData,
  supaWriteAuditLog,
} from '../supaStore.ts';
import {
  getSupabaseAdmin,
  getSupabaseAuthVerifier,
  isSupabaseConfigured,
  isVercelRuntime,
} from '../supabaseAdmin.ts';

export const authRouter = Router();

authRouter.get('/bootstrap-status', async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (isVercelRuntime() && !supa) {
    res.status(503).json({
      error:
        'Supabase environment variables (SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY) are not configured in Vercel Project Settings.',
    });
    return;
  }

  if (supa) {
    const { count, error } = await supa.from('profiles').select('*', { count: 'exact', head: true });
    if (error) {
      res.status(503).json({
        error: `Supabase connection error: ${error.message}. Ensure migrations 001_schema.sql, 002_functions_and_rls.sql, and 003_seed.sql have been executed.`,
      });
      return;
    }
    res.json({
      initialized: (count ?? 0) > 0,
      supabaseConnected: true,
    });
    return;
  }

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

authRouter.post('/bootstrap', async (req, res) => {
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

  const supa = getSupabaseAdmin();
  if (isVercelRuntime() && !supa) {
    res.status(503).json({ error: 'Supabase is not configured in Vercel environment variables.' });
    return;
  }

  if (supa) {
    try {
      const { count, error: cntErr } = await supa.from('profiles').select('*', { count: 'exact', head: true });
      if (cntErr) {
        res.status(500).json({ error: `Supabase error: ${cntErr.message}` });
        return;
      }
      if ((count ?? 0) > 0) {
        res.status(409).json({ error: 'System already initialized. Please sign in with your credentials.' });
        return;
      }

      await supaEnsureBaseSeeds(supa);

      const [{ data: superRole }, { data: admDept }, { data: medSupDes }] = await Promise.all([
        supa.from('roles').select('id, name').eq('code', 'SUPER_ADMIN').maybeSingle(),
        supa.from('departments').select('id').eq('code', 'ADM').maybeSingle(),
        supa.from('designations').select('id').eq('code', 'MED_SUP').maybeSingle(),
      ]);

      if (!superRole) {
        res.status(500).json({ error: 'System roles not initialized in Supabase.' });
        return;
      }

      const emailLower = data.email.toLowerCase();
      const usernameLower = data.username.toLowerCase();

      let userId: string | null = null;
      const { data: createdAuth, error: authErr } = await supa.auth.admin.createUser({
        email: emailLower,
        password: data.password,
        email_confirm: true,
        user_metadata: {
          employee_id: data.employee_id,
          employee_name: data.employee_name,
          username: usernameLower,
        },
      });

      if (authErr) {
        // Recover cleanly if a previous failed attempt already created the auth.users row
        const { data: listData } = await supa.auth.admin.listUsers({ page: 1, perPage: 200 });
        const existingAuth = listData?.users?.find((u) => u.email?.toLowerCase() === emailLower);
        if (!existingAuth) {
          res.status(400).json({ error: `Supabase Auth Error: ${authErr.message}` });
          return;
        }
        await supa.auth.admin.updateUserById(existingAuth.id, { password: data.password, email_confirm: true });
        userId = existingAuth.id;
      } else {
        userId = createdAuth.user?.id || null;
      }

      if (!userId) {
        res.status(500).json({ error: 'Failed to provision Super Admin auth account.' });
        return;
      }

      const { error: profErr } = await supa.from('profiles').insert({
        id: userId,
        employee_id: data.employee_id,
        employee_name: data.employee_name,
        username: usernameLower,
        email: emailLower,
        mobile_number: data.mobile_number,
        department_id: admDept?.id ?? null,
        designation_id: medSupDes?.id ?? null,
        role_id: superRole.id,
        account_status: 'Active',
        password_change_required: false,
        last_login_at: nowIsoIst(),
      });

      if (profErr) {
        res.status(500).json({ error: `Profile creation failed: ${profErr.message}` });
        return;
      }

      await supa.from('employees').upsert(
        {
          id: crypto.randomUUID(),
          employee_id: data.employee_id,
          name: data.employee_name,
          department_id: admDept?.id ?? null,
          designation_id: medSupDes?.id ?? null,
          mobile_number: data.mobile_number,
          email: emailLower,
          status: 'Active',
        },
        { onConflict: 'employee_id', ignoreDuplicates: true }
      );

      await supaSeedOperationalHospitalData(supa, userId);

      await supaWriteAuditLog(supa, {
        userId,
        username: usernameLower,
        action: 'SUPER_ADMIN_BOOTSTRAP',
        module: 'Authentication',
        recordId: userId,
        newValue: { employee_id: data.employee_id, email: emailLower, role: 'Super Administrator' },
        ipAddress: req.ip,
      });

      const user = await loadUserWithPermissions(userId);
      if (!user) {
        res.status(500).json({ error: 'Failed to load initialized Super Admin profile.' });
        return;
      }

      const token = signToken({
        userId: user.id,
        username: user.username,
        roleId: user.role_id,
        roleName: user.role_name,
      });

      res.status(201).json({ token, user });
      return;
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Supabase bootstrap failed.' });
      return;
    }
  }

  // Local SQLite fallback
  const existing = db.prepare('SELECT COUNT(*) as cnt FROM profiles').get() as { cnt: number };
  if (existing.cnt > 0) {
    res.status(409).json({ error: 'System already initialized. Please sign in with your credentials.' });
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

  const user = (await loadUserWithPermissions(userId))!;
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

authRouter.post('/login', async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Username/Email and password are required.' });
    return;
  }
  const idTrim = parsed.data.identifier.trim();
  const idLower = idTrim.toLowerCase();

  const supa = getSupabaseAdmin();
  if (supa) {
    const qLower = postgrestQuote(idLower);
    const qTrim = postgrestQuote(idTrim);
    const { data: candidates } = await supa
      .from('profiles')
      .select('id, username, email, employee_id, account_status, account_expiry_date')
      .or(`username.eq.${qLower},email.eq.${qLower},employee_id.eq.${qTrim},employee_id.ilike.${qTrim}`)
      .limit(10);

    const row = (candidates || []).find(
      (p) =>
        String(p.username).toLowerCase() === idLower ||
        String(p.email).toLowerCase() === idLower ||
        String(p.employee_id).toLowerCase() === idLower
    );

    const verifier = getSupabaseAuthVerifier();
    let verified = false;
    if (row && verifier) {
      const { error: signErr } = await verifier.auth.signInWithPassword({
        email: String(row.email),
        password: parsed.data.password,
      });
      verified = !signErr;
    }

    if (!row || !verified) {
      await supa
        .from('login_history')
        .insert({
          id: crypto.randomUUID(),
          user_id: row?.id ?? null,
          username: idLower,
          status: 'Failed',
          ip_address: req.ip ?? null,
          user_agent: req.headers['user-agent'] ?? null,
        })
        .then(() => null, () => null);

      res.status(401).json({ error: 'Invalid credentials. Please verify your username/email and password.' });
      return;
    }

    if (row.account_status !== 'Active') {
      res.status(403).json({ error: `Account is ${row.account_status}. Contact the Super Administrator.` });
      return;
    }

    if (row.account_expiry_date) {
      const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      if (String(row.account_expiry_date) < todayIst) {
        res.status(403).json({ error: 'Your account validity period has expired.' });
        return;
      }
    }

    const [user] = await Promise.all([
      loadUserWithPermissions(String(row.id)),
      supa
        .from('profiles')
        .update({ last_login_at: nowIsoIst(), updated_at: nowIsoIst() })
        .eq('id', row.id),
      supa
        .from('login_history')
        .insert({
          id: crypto.randomUUID(),
          user_id: row.id,
          username: String(row.username),
          status: 'Success',
          ip_address: req.ip ?? null,
          user_agent: req.headers['user-agent'] ?? null,
        })
        .then(() => null, () => null),
    ]);
    if (!user) {
      res.status(403).json({ error: 'User role or permissions unavailable.' });
      return;
    }

    const token = signToken({
      userId: user.id,
      username: user.username,
      roleId: user.role_id,
      roleName: user.role_name,
    });
    res.json({ token, user });
    return;
  }

  // Local SQLite login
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

  const user = (await loadUserWithPermissions(row.id))!;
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

  const supa = getSupabaseAdmin();
  if (supa) {
    const verifier = getSupabaseAuthVerifier();
    const { error: verifyErr } = await verifier!.auth.signInWithPassword({
      email: req.user!.email,
      password: current_password,
    });
    if (verifyErr) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }

    const { error: updErr } = await supa.auth.admin.updateUserById(req.user!.id, { password: new_password });
    if (updErr) {
      res.status(400).json({ error: updErr.message });
      return;
    }

    await supa
      .from('profiles')
      .update({ password_change_required: false, updated_at: nowIsoIst() })
      .eq('id', req.user!.id);

    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'PASSWORD_CHANGED',
      module: 'Authentication',
      recordId: req.user!.id,
      ipAddress: req.ip,
    });

    invalidateUserAuthCache(req.user!.id);
    const updated = await loadUserWithPermissions(req.user!.id);
    res.json({ message: 'Password updated successfully.', user: updated });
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

  const updated = await loadUserWithPermissions(req.user!.id);
  res.json({ message: 'Password updated successfully.', user: updated });
});

// ============================================================================
// USER MANAGEMENT & RBAC ROUTES
// ============================================================================
export const usersRouter = Router();
usersRouter.use(requireAuth);

usersRouter.get('/', requirePermission('users', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: profilesRows }, roles, depts, desigs] = await Promise.all([
      supa
        .from('profiles')
        .select(
          'id, employee_id, employee_name, username, email, mobile_number, department_id, designation_id, role_id, account_status, password_change_required, account_expiry_date, last_login_at, created_at, created_by'
        )
        .order('created_at', { ascending: false }),
      supaCachedSelect<Record<string, unknown>>(supa, 'roles', 'id, code, name', 60_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'departments', 'id, name', 30_000),
      supaCachedSelect<Record<string, unknown>>(supa, 'designations', 'id, name', 30_000),
    ]);
    const profiles = (profilesRows || []) as Array<Record<string, unknown>>;
    const roleMap = indexBy(roles);
    const deptMap = indexBy(depts);
    const desigMap = indexBy(desigs);
    const profMap = indexBy(profiles);

    const users = profiles.map((p) => {
      const r = roleMap.get(String(p.role_id));
      const d = p.department_id ? deptMap.get(String(p.department_id)) : undefined;
      const des = p.designation_id ? desigMap.get(String(p.designation_id)) : undefined;
      const cb = p.created_by ? profMap.get(String(p.created_by)) : undefined;
      return {
        ...p,
        department_name: d?.name ?? null,
        designation_name: des?.name ?? null,
        role_code: r?.code ?? null,
        role_name: r?.name ?? null,
        created_by_name: cb?.employee_name ?? null,
      };
    });
    res.json({ users });
    return;
  }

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

  const supa = getSupabaseAdmin();
  if (supa) {
    const qUser = postgrestQuote(d.username.toLowerCase());
    const qEmail = postgrestQuote(d.email.toLowerCase());
    const qEmp = postgrestQuote(d.employee_id.trim());
    const { data: dupRows } = await supa
      .from('profiles')
      .select('id, username, email, employee_id')
      .or(`username.eq.${qUser},email.eq.${qEmail},employee_id.ilike.${qEmp}`)
      .limit(5);
    const dup = (dupRows || []).find(
      (p) =>
        String(p.username).toLowerCase() === d.username.toLowerCase() ||
        String(p.email).toLowerCase() === d.email.toLowerCase() ||
        String(p.employee_id).toLowerCase() === d.employee_id.toLowerCase()
    );
    if (dup) {
      res.status(409).json({ error: 'Username, Email, or Employee ID already exists.' });
      return;
    }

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
    if (supaErr || !supaUser.user?.id) {
      res.status(400).json({ error: `Supabase Auth Error: ${supaErr?.message || 'Unable to create auth user.'}` });
      return;
    }

    const userId = supaUser.user.id;
    const { error: profErr } = await supa.from('profiles').insert({
      id: userId,
      employee_id: d.employee_id,
      employee_name: d.employee_name,
      username: d.username.toLowerCase(),
      email: d.email.toLowerCase(),
      mobile_number: d.mobile_number,
      department_id: d.department_id,
      designation_id: d.designation_id || null,
      role_id: d.role_id,
      account_status: d.account_status,
      password_change_required: d.password_change_required,
      account_expiry_date: d.account_expiry_date || null,
      created_by: req.user!.id,
    });
    if (profErr) {
      res.status(400).json({ error: profErr.message });
      return;
    }

    await supa.from('employees').upsert(
      {
        id: crypto.randomUUID(),
        employee_id: d.employee_id,
        name: d.employee_name,
        department_id: d.department_id,
        designation_id: d.designation_id || null,
        mobile_number: d.mobile_number,
        email: d.email.toLowerCase(),
        status: 'Active',
      },
      { onConflict: 'employee_id', ignoreDuplicates: true }
    );

    await supaWriteAuditLog(supa, {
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

    invalidateSupaLookupCache('profiles');
    invalidateSupaLookupCache('employees');
    res.status(201).json({ id: userId, message: 'User account created successfully.' });
    return;
  }

  const dup = db
    .prepare('SELECT id FROM profiles WHERE lower(username) = ? OR lower(email) = ? OR lower(employee_id) = ?')
    .get(d.username.toLowerCase(), d.email.toLowerCase(), d.employee_id.toLowerCase());
  if (dup) {
    res.status(409).json({ error: 'Username, Email, or Employee ID already exists.' });
    return;
  }

  const userId: string = crypto.randomUUID();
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

usersRouter.patch('/:id', requirePermission('users', 'edit'), async (req: AuthenticatedRequest, res) => {
  const { id } = req.params;
  const parsed = updateUserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid update payload.' });
    return;
  }
  const d = parsed.data;

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: existing } = await supa.from('profiles').select('*').eq('id', id).maybeSingle();
    if (!existing) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const patch: Record<string, unknown> = { updated_at: nowIsoIst() };
    if (d.employee_name !== undefined) patch.employee_name = d.employee_name;
    if (d.mobile_number !== undefined) patch.mobile_number = d.mobile_number;
    if (d.department_id !== undefined) patch.department_id = d.department_id;
    if (d.designation_id !== undefined) patch.designation_id = d.designation_id;
    if (d.role_id !== undefined) patch.role_id = d.role_id;
    if (d.account_status !== undefined) patch.account_status = d.account_status;
    if (d.password_change_required !== undefined) patch.password_change_required = d.password_change_required;
    if (d.account_expiry_date !== undefined) patch.account_expiry_date = d.account_expiry_date || null;

    const { error } = await supa.from('profiles').update(patch).eq('id', id);
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    invalidateUserAuthCache(id);
    invalidateSupaLookupCache('profiles');
    await supaWriteAuditLog(supa, {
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
    return;
  }

  const existing = db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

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

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: target } = await supa.from('profiles').select('id, username').eq('id', id).maybeSingle();
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const { error: authErr } = await supa.auth.admin.updateUserById(id, { password: parsed.data.new_password });
    if (authErr) {
      res.status(400).json({ error: authErr.message });
      return;
    }

    await supa
      .from('profiles')
      .update({ password_change_required: parsed.data.password_change_required, updated_at: nowIsoIst() })
      .eq('id', id);

    invalidateUserAuthCache(id);
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'PASSWORD_RESET_BY_ADMIN',
      module: 'User Management',
      recordId: id,
      newValue: { target_username: target.username, force_change: parsed.data.password_change_required },
      ipAddress: req.ip,
    });

    res.json({ message: `Password reset for ${target.username}.` });
    return;
  }

  const target = db.prepare('SELECT id, username FROM profiles WHERE id = ?').get(id) as
    | { id: string; username: string }
    | undefined;
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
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

usersRouter.get('/login-history', requirePermission('users', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    const [{ data: histRows }, profiles] = await Promise.all([
      supa.from('login_history').select('*').order('created_at', { ascending: false }).limit(200),
      supaCachedSelect<Record<string, unknown>>(supa, 'profiles', 'id, employee_name', 30_000),
    ]);
    const profMap = indexBy(profiles);
    const history = (histRows || []).map((lh) => ({
      ...lh,
      employee_name: lh.user_id ? profMap.get(String(lh.user_id))?.employee_name ?? null : null,
    }));
    res.json({ history });
    return;
  }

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

usersRouter.get('/roles', requirePermission('users', 'view'), async (_req, res) => {
  const supa = getSupabaseAdmin();
  if (supa) {
    let [roles, permissions, rpRows] = await Promise.all([
      supaCachedSelect<Record<string, unknown>>(supa, 'roles', 'id, code, name, description, is_system, is_active', 60_000, 'name', true),
      supaCachedSelect<Record<string, unknown>>(supa, 'permissions', 'id, module, action, description', 300_000, 'module', true),
      supa.from('role_permissions').select('role_id, permission_id').eq('granted', true),
    ]);
    if (roles.length === 0 || permissions.length === 0) {
      await supaEnsureBaseSeeds(supa);
      invalidateSupaLookupCache('roles');
      invalidateSupaLookupCache('permissions');
      [roles, permissions, rpRows] = await Promise.all([
        supaCachedSelect<Record<string, unknown>>(supa, 'roles', 'id, code, name, description, is_system, is_active', 60_000, 'name', true),
        supaCachedSelect<Record<string, unknown>>(supa, 'permissions', 'id, module, action, description', 300_000, 'module', true),
        supa.from('role_permissions').select('role_id, permission_id').eq('granted', true),
      ]);
      invalidateRbacCache();
    }
    res.json({ roles, permissions, rolePermissions: rpRows.data || [] });
    return;
  }

  const roles = db.prepare('SELECT * FROM roles ORDER BY name').all();
  const perms = db.prepare('SELECT * FROM permissions ORDER BY module, action').all();
  const rolePerms = db.prepare('SELECT role_id, permission_id FROM role_permissions WHERE granted = 1').all();
  res.json({ roles, permissions: perms, rolePermissions: rolePerms });
});

const createRoleSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(240).optional().nullable(),
});

usersRouter.post('/roles', requirePermission('users', 'configure'), async (req: AuthenticatedRequest, res) => {
  const parsed = createRoleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Role code and name are required.' });
    return;
  }
  const code = parsed.data.code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_');
  const name = parsed.data.name.trim();
  const description = parsed.data.description?.trim() || null;
  const roleId = crypto.randomUUID();

  const supa = getSupabaseAdmin();
  if (supa) {
    const { data: dup } = await supa
      .from('roles')
      .select('id')
      .or(`code.eq.${code},name.ilike.${name}`)
      .limit(1);
    if ((dup || []).length > 0) {
      res.status(409).json({ error: 'A role with this code or name already exists.' });
      return;
    }

    const { error } = await supa.from('roles').insert({
      id: roleId,
      code,
      name,
      description,
      is_system: false,
      is_active: true,
    });
    if (error) {
      res.status(400).json({ error: error.message });
      return;
    }

    invalidateRbacCache();
    invalidateSupaLookupCache('roles');
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ROLE_CREATED',
      module: 'Role Management',
      recordId: roleId,
      newValue: { code, name, description },
      ipAddress: req.ip,
    });
    res.status(201).json({ id: roleId, code, name, description, message: 'Role created successfully.' });
    return;
  }

  const dup = db
    .prepare('SELECT id FROM roles WHERE upper(code) = ? OR lower(name) = lower(?)')
    .get(code, name);
  if (dup) {
    res.status(409).json({ error: 'A role with this code or name already exists.' });
    return;
  }

  db.prepare('INSERT INTO roles (id, code, name, description, is_system, is_active) VALUES (?, ?, ?, ?, 0, 1)').run(
    roleId,
    code,
    name,
    description
  );
  writeAuditLog({
    userId: req.user!.id,
    username: req.user!.username,
    action: 'ROLE_CREATED',
    module: 'Role Management',
    recordId: roleId,
    newValue: { code, name, description },
    ipAddress: req.ip,
  });
  res.status(201).json({ id: roleId, code, name, description, message: 'Role created successfully.' });
});

usersRouter.put('/roles/:roleId/permissions', requirePermission('users', 'configure'), async (req: AuthenticatedRequest, res) => {
  const { roleId } = req.params;
  const schema = z.object({ permissionIds: z.array(z.string()) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid permissions payload.' });
    return;
  }

  const supa = getSupabaseAdmin();
  if (supa) {
    await supa.from('role_permissions').delete().eq('role_id', roleId);
    if (parsed.data.permissionIds.length > 0) {
      const inserts = parsed.data.permissionIds.map((pid) => ({
        id: crypto.randomUUID(),
        role_id: roleId,
        permission_id: pid,
        granted: true,
      }));
      const { error } = await supa.from('role_permissions').insert(inserts);
      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
    }
    invalidateRbacCache();
    await supaWriteAuditLog(supa, {
      userId: req.user!.id,
      username: req.user!.username,
      action: 'ROLE_PERMISSIONS_UPDATED',
      module: 'Role Management',
      recordId: roleId,
      newValue: { permission_count: parsed.data.permissionIds.length },
      ipAddress: req.ip,
    });
    res.json({ message: 'Role permissions saved.' });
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
