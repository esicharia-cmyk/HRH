import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { db } from './db.ts';
import { getSupabaseAdmin } from './supabaseAdmin.ts';

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSigningSecret(): string {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return crypto
      .createHmac('sha256', process.env.SUPABASE_SERVICE_ROLE_KEY)
      .update('ham-gpms-session-signing-v1')
      .digest('hex');
  }
  return EPHEMERAL_SECRET;
}

// Short-lived in-memory caches to avoid 6 Supabase HTTP calls on every serverless request
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}
const USER_AUTH_CACHE_TTL_MS = 20_000;
const RBAC_CACHE_TTL_MS = 60_000;
const PERMS_CACHE_TTL_MS = 300_000;

const userAuthCache = new Map<string, CacheEntry<AuthenticatedUser>>();
let permsCache: CacheEntry<Map<string, { module: string; action: string }>> | null = null;
let rolePermsCache: CacheEntry<Map<string, string[]>> | null = null;
let rolesByIdCache: CacheEntry<Map<string, { id: string; code: string; name: string }>> | null = null;

export function invalidateUserAuthCache(userId?: string): void {
  if (userId) userAuthCache.delete(userId);
  else userAuthCache.clear();
}

export function invalidateRbacCache(): void {
  permsCache = null;
  rolePermsCache = null;
  rolesByIdCache = null;
  userAuthCache.clear();
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export interface TokenPayload {
  userId: string;
  username: string;
  roleId: string;
  roleName: string;
  exp: number;
}

export function signToken(payload: Omit<TokenPayload, 'exp'>, ttlSeconds = 12 * 3600): string {
  const fullPayload: TokenPayload = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(fullPayload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export interface AuthenticatedUser {
  id: string;
  employee_id: string;
  employee_name: string;
  username: string;
  email: string;
  mobile_number: string | null;
  department_id: string | null;
  department_name: string | null;
  designation_id: string | null;
  designation_name: string | null;
  role_id: string;
  role_code: string;
  role_name: string;
  account_status: string;
  password_change_required: boolean;
  permissions: Record<string, string[]>;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

export async function loadUserWithPermissions(userId: string): Promise<AuthenticatedUser | null> {
  const supa = getSupabaseAdmin();
  if (supa) {
    const now = Date.now();
    const cachedUser = userAuthCache.get(userId);
    if (cachedUser && cachedUser.expiresAt > now) {
      return cachedUser.value;
    }

    const { data: prof } = await supa
      .from('profiles')
      .select(
        'id, employee_id, employee_name, username, email, mobile_number, department_id, designation_id, role_id, account_status, password_change_required, account_expiry_date'
      )
      .eq('id', userId)
      .maybeSingle();
    if (!prof || prof.account_status !== 'Active') return null;

    if (prof.account_expiry_date) {
      const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      if (String(prof.account_expiry_date) < todayIst) return null;
    }

    const needPerms = !permsCache || permsCache.expiresAt <= now;
    const needRolePerms = !rolePermsCache || rolePermsCache.expiresAt <= now;
    const needRoles = !rolesByIdCache || rolesByIdCache.expiresAt <= now;

    const [{ data: dept }, { data: desig }, rolesRes, rpRes, permRes] = await Promise.all([
      prof.department_id
        ? supa.from('departments').select('name').eq('id', prof.department_id).maybeSingle()
        : Promise.resolve({ data: null }),
      prof.designation_id
        ? supa.from('designations').select('name').eq('id', prof.designation_id).maybeSingle()
        : Promise.resolve({ data: null }),
      needRoles ? supa.from('roles').select('id, code, name') : Promise.resolve({ data: null }),
      needRolePerms
        ? supa.from('role_permissions').select('role_id, permission_id').eq('granted', true)
        : Promise.resolve({ data: null }),
      needPerms ? supa.from('permissions').select('id, module, action') : Promise.resolve({ data: null }),
    ]);

    if (needRoles && rolesRes.data) {
      const rMap = new Map<string, { id: string; code: string; name: string }>();
      for (const r of rolesRes.data) rMap.set(String(r.id), { id: String(r.id), code: String(r.code), name: String(r.name) });
      rolesByIdCache = { value: rMap, expiresAt: now + RBAC_CACHE_TTL_MS };
    }
    if (needPerms && permRes.data) {
      const pMap = new Map<string, { module: string; action: string }>();
      for (const p of permRes.data) pMap.set(String(p.id), { module: String(p.module), action: String(p.action) });
      permsCache = { value: pMap, expiresAt: now + PERMS_CACHE_TTL_MS };
    }
    if (needRolePerms && rpRes.data) {
      const rpMap = new Map<string, string[]>();
      for (const rp of rpRes.data) {
        const rid = String(rp.role_id);
        const list = rpMap.get(rid) || [];
        list.push(String(rp.permission_id));
        rpMap.set(rid, list);
      }
      rolePermsCache = { value: rpMap, expiresAt: now + RBAC_CACHE_TTL_MS };
    }

    const role = rolesByIdCache?.value.get(String(prof.role_id));
    if (!role) return null;

    const permMap = permsCache?.value ?? new Map<string, { module: string; action: string }>();
    const grantedIds = rolePermsCache?.value.get(String(prof.role_id)) || [];

    const permissions: Record<string, string[]> = {};
    for (const pid of grantedIds) {
      const pm = permMap.get(pid);
      if (!pm) continue;
      if (!permissions[pm.module]) permissions[pm.module] = [];
      permissions[pm.module].push(pm.action);
    }

    const authUser: AuthenticatedUser = {
      id: String(prof.id),
      employee_id: String(prof.employee_id),
      employee_name: String(prof.employee_name),
      username: String(prof.username),
      email: String(prof.email),
      mobile_number: prof.mobile_number ? String(prof.mobile_number) : null,
      department_id: prof.department_id ? String(prof.department_id) : null,
      department_name: dept?.name ? String(dept.name) : null,
      designation_id: prof.designation_id ? String(prof.designation_id) : null,
      designation_name: desig?.name ? String(desig.name) : null,
      role_id: String(role.id),
      role_code: String(role.code),
      role_name: String(role.name),
      account_status: String(prof.account_status),
      password_change_required: Boolean(prof.password_change_required),
      permissions,
    };
    userAuthCache.set(userId, { value: authUser, expiresAt: now + USER_AUTH_CACHE_TTL_MS });
    return authUser;
  }

  const row = db
    .prepare(
      `SELECT p.id, p.employee_id, p.employee_name, p.username, p.email, p.mobile_number,
              p.department_id, d.name AS department_name,
              p.designation_id, des.name AS designation_name,
              p.role_id, r.code AS role_code, r.name AS role_name,
              p.account_status, p.password_change_required, p.account_expiry_date
       FROM profiles p
       JOIN roles r ON r.id = p.role_id
       LEFT JOIN departments d ON d.id = p.department_id
       LEFT JOIN designations des ON des.id = p.designation_id
       WHERE p.id = ?`
    )
    .get(userId) as Record<string, unknown> | undefined;

  if (!row) return null;
  if (row.account_status !== 'Active') return null;

  if (row.account_expiry_date) {
    const todayIst = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    if (String(row.account_expiry_date) < todayIst) return null;
  }

  const permRows = db
    .prepare(
      `SELECT perm.module, perm.action
       FROM role_permissions rp
       JOIN permissions perm ON perm.id = rp.permission_id
       WHERE rp.role_id = ? AND rp.granted = 1`
    )
    .all(String(row.role_id)) as Array<{ module: string; action: string }>;

  const permissions: Record<string, string[]> = {};
  for (const pr of permRows) {
    if (!permissions[pr.module]) permissions[pr.module] = [];
    permissions[pr.module].push(pr.action);
  }

  return {
    id: String(row.id),
    employee_id: String(row.employee_id),
    employee_name: String(row.employee_name),
    username: String(row.username),
    email: String(row.email),
    mobile_number: row.mobile_number ? String(row.mobile_number) : null,
    department_id: row.department_id ? String(row.department_id) : null,
    department_name: row.department_name ? String(row.department_name) : null,
    designation_id: row.designation_id ? String(row.designation_id) : null,
    designation_name: row.designation_name ? String(row.designation_name) : null,
    role_id: String(row.role_id),
    role_code: String(row.role_code),
    role_name: String(row.role_name),
    account_status: String(row.account_status),
    password_change_required: Number(row.password_change_required) === 1,
    permissions,
  };
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = authHeader.slice(7).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Session expired or invalid.' });
    return;
  }
  try {
    const user = await loadUserWithPermissions(payload.userId);
    if (!user) {
      res.status(401).json({ error: 'Account inactive, expired, or unavailable.' });
      return;
    }
    req.user = user;
    next();
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Authentication lookup failed.' });
  }
}

export function hasPermission(user: AuthenticatedUser, module: string, action: string): boolean {
  if (user.role_code === 'SUPER_ADMIN') return true;
  const actions = user.permissions[module];
  return Array.isArray(actions) && actions.includes(action);
}

export function requirePermission(module: string, action: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!hasPermission(req.user, module, action)) {
      res.status(403).json({
        error: `Access denied: ${req.user.role_name} does not have '${action}' permission on '${module}'.`,
      });
      return;
    }
    next();
  };
}
