import crypto from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_EMAIL_RULES, DEFAULT_EMAIL_TEMPLATES } from './emailDefaults.ts';

export function nowIsoIst(): string {
  return new Date().toISOString();
}

export function todayDateIst(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function currentTimeIst(): string {
  return new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
}

export async function supaSelectAll<T = Record<string, unknown>>(
  supa: SupabaseClient,
  table: string,
  orderCol?: string,
  ascending = true
): Promise<T[]> {
  let q = supa.from(table).select('*');
  if (orderCol) q = q.order(orderCol, { ascending });
  const { data, error } = await q;
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data || []) as T[];
}

interface SupaCacheEntry<T> {
  value: T;
  expiresAt: number;
}

const lookupCache = new Map<string, SupaCacheEntry<unknown[]>>();
const lookupInflight = new Map<string, Promise<unknown[]>>();

export async function supaCachedSelect<T = Record<string, unknown>>(
  supa: SupabaseClient,
  table: string,
  selectCols = '*',
  ttlMs = 30_000,
  orderCol?: string,
  ascending = true
): Promise<T[]> {
  const key = `${table}|${selectCols}|${orderCol ?? ''}|${ascending}`;
  const now = Date.now();
  const hit = lookupCache.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value as T[];
  }

  const pending = lookupInflight.get(key);
  if (pending) {
    return (await pending) as T[];
  }

  const loader = (async () => {
    try {
      let q = supa.from(table).select(selectCols);
      if (orderCol) q = q.order(orderCol, { ascending });
      const { data, error } = await q;
      if (error) throw new Error(`${table}: ${error.message}`);
      const rows = (data || []) as unknown[];
      lookupCache.set(key, { value: rows, expiresAt: Date.now() + ttlMs });
      return rows;
    } finally {
      lookupInflight.delete(key);
    }
  })();

  lookupInflight.set(key, loader);
  return (await loader) as T[];
}

export function invalidateSupaLookupCache(table?: string): void {
  if (!table) {
    lookupCache.clear();
    return;
  }
  const prefix = `${table}|`;
  for (const key of lookupCache.keys()) {
    if (key.startsWith(prefix)) lookupCache.delete(key);
  }
}

let dashboardSummaryCache: SupaCacheEntry<unknown> | null = null;

export function getCachedDashboardSummary<T>(): T | null {
  if (dashboardSummaryCache && dashboardSummaryCache.expiresAt > Date.now()) {
    return dashboardSummaryCache.value as T;
  }
  return null;
}

export function setCachedDashboardSummary<T>(value: T, ttlMs = 15_000): void {
  dashboardSummaryCache = { value, expiresAt: Date.now() + ttlMs };
}

export function invalidateDashboardCache(): void {
  dashboardSummaryCache = null;
}

export function postgrestQuote(raw: string): string {
  const cleaned = raw.replace(/[\\"]/g, '').trim();
  return `"${cleaned}"`;
}

export function indexBy<T extends Record<string, unknown>>(rows: T[], key = 'id'): Map<string, T> {
  const m = new Map<string, T>();
  for (const r of rows) {
    const k = r[key];
    if (k !== undefined && k !== null) m.set(String(k), r);
  }
  return m;
}

export async function supaWriteAuditLog(
  supa: SupabaseClient,
  params: {
    userId?: string | null;
    username: string;
    action: string;
    module: string;
    recordId?: string | null;
    previousValue?: unknown;
    newValue?: unknown;
    ipAddress?: string | null;
  }
): Promise<void> {
  await supa
    .from('audit_logs')
    .insert({
      id: crypto.randomUUID(),
      user_id: params.userId ?? null,
      username: params.username,
      action: params.action,
      module: params.module,
      record_id: params.recordId ?? null,
      previous_value: params.previousValue ?? null,
      new_value: params.newValue ?? null,
      ip_address: params.ipAddress ?? null,
    })
    .then(() => null, () => null);
}

export async function supaWriteMasterChangeLog(
  supa: SupabaseClient,
  params: {
    masterTable: string;
    recordId: string;
    action: string;
    changedBy?: string | null;
    changedByUsername: string;
    previousValue?: unknown;
    newValue?: unknown;
  }
): Promise<void> {
  await supa
    .from('master_change_logs')
    .insert({
      id: crypto.randomUUID(),
      master_table: params.masterTable,
      record_id: params.recordId,
      action: params.action,
      changed_by: params.changedBy ?? null,
      changed_by_username: params.changedByUsername,
      previous_value: params.previousValue ?? null,
      new_value: params.newValue ?? null,
    })
    .then(() => null, () => null);
}

export async function supaCreateNotification(
  supa: SupabaseClient,
  params: {
    recipientUserId?: string | null;
    recipientRole?: string | null;
    type: string;
    title: string;
    message: string;
    module?: string;
    recordId?: string;
  }
): Promise<void> {
  await supa
    .from('notifications')
    .insert({
      id: crypto.randomUUID(),
      recipient_user_id: params.recipientUserId ?? null,
      recipient_role: params.recipientRole ?? null,
      notification_type: params.type,
      title: params.title,
      message: params.message,
      module: params.module ?? null,
      record_id: params.recordId ?? null,
      is_read: false,
    })
    .then(() => null, () => null);
}

let financialYearCache: SupaCacheEntry<string> | null = null;

export function invalidateFinancialYearCache(): void {
  financialYearCache = null;
}

export async function supaGenerateDocumentNumber(
  supa: SupabaseClient,
  moduleKey: 'OUTWARD' | 'INWARD' | 'TRANSFER' | 'REPAIR'
): Promise<string> {
  let fy: string;
  if (financialYearCache && financialYearCache.expiresAt > Date.now()) {
    fy = financialYearCache.value;
  } else {
    const { data: fyRow } = await supa
      .from('system_settings')
      .select('setting_value')
      .eq('setting_key', 'financial_year')
      .maybeSingle();
    fy = (fyRow?.setting_value as string) || '2026-27';
    financialYearCache = { value: fy, expiresAt: Date.now() + 30_000 };
  }

  const { data: rpcNum, error: rpcErr } = await supa.rpc('generate_document_number', {
    p_module: moduleKey,
    p_fy: fy,
  });
  if (!rpcErr && typeof rpcNum === 'string' && rpcNum.length > 0) {
    return rpcNum;
  }

  // Fallback sequence update if RPC function was not created
  const { data: row } = await supa
    .from('gate_pass_prefixes')
    .select('id, prefix, next_sequence')
    .eq('module', moduleKey)
    .maybeSingle();

  if (!row) {
    const prefix = moduleKey.slice(0, 3);
    await supa.from('gate_pass_prefixes').insert({
      id: crypto.randomUUID(),
      module: moduleKey,
      prefix,
      next_sequence: 2,
      is_active: true,
    });
    return `${prefix}/${fy}/00001`;
  }

  const seq = Number(row.next_sequence || 1);
  await supa
    .from('gate_pass_prefixes')
    .update({ next_sequence: seq + 1 })
    .eq('id', row.id);
  return `${row.prefix}/${fy}/${String(seq).padStart(5, '0')}`;
}

async function upsertSimple(
  supa: SupabaseClient,
  table: string,
  rows: Array<Record<string, unknown>>,
  conflictCol = 'code'
): Promise<void> {
  if (rows.length === 0) return;
  const { error } = await supa.from(table).upsert(rows, { onConflict: conflictCol, ignoreDuplicates: true });
  if (error) {
    // Retry without optional description if 004_vercel_runtime.sql wasn't applied
    if (error.message.includes('description')) {
      const stripped = rows.map(({ description: _d, ...rest }) => rest);
      await supa.from(table).upsert(stripped, { onConflict: conflictCol, ignoreDuplicates: true });
    }
  }
}

export async function supaEnsureBaseSeeds(supa: SupabaseClient): Promise<void> {
  // 1. Ensure 13 Hospital Roles
  const rolesData = [
    ['SUPER_ADMIN', 'Super Administrator', 'Full system authority over users, masters, workflows, and settings'],
    ['HOSP_ADMIN', 'Hospital Administrator', 'Hospital-wide operational and approval authority'],
    ['IT_DEPT', 'IT Department', 'Manages IT, Computers, Servers, Networking and Software Licenses'],
    ['BIOMED_DEPT', 'Biomedical Department', 'Manages Medical, Biomedical, Lab, Radiology and OT Equipment'],
    ['MAINT_DEPT', 'Maintenance Department', 'Manages Electrical, HVAC, Infrastructure and Facility Equipment'],
    ['PURCHASE_DEPT', 'Purchase Department', 'Manages Vendor onboarding, POs and New Inward Receipts'],
    ['ACCOUNTS_DEPT', 'Accounts Department', 'Reviews asset valuation, invoices and repair costs'],
    ['ADMIN_DEPT', 'Administration Department', 'General administration and asset custody coordination'],
    ['DEPT_HOD', 'Department HOD', 'Departmental Head approval for requests and transfers'],
    ['DEPT_USER', 'Department User', 'Raises outward, repair, and transfer requests for assigned department'],
    ['SEC_SUPERVISOR', 'Security Supervisor', 'Supervises security gates and verifies outward movements'],
    ['SEC_OPERATOR', 'Security Gate Operator', 'Verifies physical inward/outward movement without modifying approved quantities'],
    ['MGMT_AUDITOR', 'Management / Auditor', 'Read-only access to management dashboard, reports, and audit trail'],
  ].map(([code, name, description]) => ({
    code,
    name,
    description,
    is_system: true,
    is_active: true,
  }));

  await supa.from('roles').upsert(rolesData, { onConflict: 'code', ignoreDuplicates: true });

  // 2. Ensure Permissions & Role Permissions if empty
  const { count: permCount } = await supa.from('permissions').select('*', { count: 'exact', head: true });
  if (!permCount || permCount === 0) {
    const modules = [
      'dashboard', 'assets', 'inward', 'outward', 'returns', 'repairs',
      'transfers', 'approvals', 'security_gate', 'vendors', 'masters',
      'users', 'reports', 'audit_trail', 'settings',
    ];
    const actions = [
      'view', 'create', 'edit', 'delete', 'submit', 'approve',
      'reject', 'verify', 'cancel', 'export', 'print', 'configure',
    ];
    const permRows: Array<{ id: string; module: string; action: string; description: string }> = [];
    for (const mod of modules) {
      for (const act of actions) {
        permRows.push({
          id: crypto.randomUUID(),
          module: mod,
          action: act,
          description: `${act} in ${mod}`,
        });
      }
    }
    await supa.from('permissions').upsert(permRows, { onConflict: 'module,action', ignoreDuplicates: true });

    const { data: allRoles } = await supa.from('roles').select('id, code');
    const { data: allPerms } = await supa.from('permissions').select('id, module, action');

    const roleIds: Record<string, string> = {};
    for (const r of allRoles || []) roleIds[r.code as string] = r.id as string;
    const permIds: Record<string, string> = {};
    for (const p of allPerms || []) permIds[`${p.module}:${p.action}`] = p.id as string;

    const rpRows: Array<{ id: string; role_id: string; permission_id: string; granted: boolean }> = [];
    const grant = (roleCode: string, mod: string, acts: string[]) => {
      const rId = roleIds[roleCode];
      if (!rId) return;
      for (const act of acts) {
        const pId = permIds[`${mod}:${act}`];
        if (pId) rpRows.push({ id: crypto.randomUUID(), role_id: rId, permission_id: pId, granted: true });
      }
    };

    for (const mod of modules) grant('SUPER_ADMIN', mod, actions);
    for (const mod of modules.filter((m) => m !== 'users' && m !== 'settings')) {
      grant('HOSP_ADMIN', mod, ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export', 'print', 'verify']);
    }
    grant('HOSP_ADMIN', 'users', ['view']);
    grant('HOSP_ADMIN', 'settings', ['view']);

    for (const rc of ['IT_DEPT', 'BIOMED_DEPT', 'MAINT_DEPT', 'PURCHASE_DEPT', 'ADMIN_DEPT']) {
      grant(rc, 'dashboard', ['view']);
      grant(rc, 'assets', ['view', 'create', 'edit', 'export', 'print']);
      grant(rc, 'inward', ['view', 'create', 'submit', 'print', 'export']);
      grant(rc, 'outward', ['view', 'create', 'submit', 'print', 'export']);
      grant(rc, 'returns', ['view', 'create', 'export', 'print']);
      grant(rc, 'repairs', ['view', 'create', 'edit', 'submit', 'approve', 'print']);
      grant(rc, 'transfers', ['view', 'create', 'submit', 'approve', 'print']);
      grant(rc, 'approvals', ['view', 'approve', 'reject']);
      grant(rc, 'vendors', ['view', 'create', 'edit']);
      grant(rc, 'reports', ['view', 'export', 'print']);
    }

    grant('ACCOUNTS_DEPT', 'dashboard', ['view']);
    grant('ACCOUNTS_DEPT', 'assets', ['view', 'export', 'print']);
    grant('ACCOUNTS_DEPT', 'inward', ['view', 'export', 'print']);
    grant('ACCOUNTS_DEPT', 'outward', ['view', 'export', 'print']);
    grant('ACCOUNTS_DEPT', 'repairs', ['view', 'approve', 'export', 'print']);
    grant('ACCOUNTS_DEPT', 'vendors', ['view', 'export']);
    grant('ACCOUNTS_DEPT', 'reports', ['view', 'export', 'print']);

    grant('DEPT_HOD', 'dashboard', ['view']);
    grant('DEPT_HOD', 'assets', ['view', 'print']);
    grant('DEPT_HOD', 'inward', ['view', 'create', 'submit', 'print']);
    grant('DEPT_HOD', 'outward', ['view', 'create', 'submit', 'approve', 'reject', 'print']);
    grant('DEPT_HOD', 'returns', ['view', 'print']);
    grant('DEPT_HOD', 'repairs', ['view', 'create', 'approve', 'reject']);
    grant('DEPT_HOD', 'transfers', ['view', 'create', 'approve', 'reject']);
    grant('DEPT_HOD', 'approvals', ['view', 'approve', 'reject']);
    grant('DEPT_HOD', 'reports', ['view', 'export', 'print']);

    grant('DEPT_USER', 'dashboard', ['view']);
    grant('DEPT_USER', 'assets', ['view', 'print']);
    grant('DEPT_USER', 'inward', ['view', 'create', 'submit', 'print']);
    grant('DEPT_USER', 'outward', ['view', 'create', 'submit', 'print']);
    grant('DEPT_USER', 'returns', ['view']);
    grant('DEPT_USER', 'repairs', ['view', 'create', 'submit']);
    grant('DEPT_USER', 'transfers', ['view', 'create', 'submit']);

    grant('SEC_SUPERVISOR', 'dashboard', ['view']);
    grant('SEC_SUPERVISOR', 'assets', ['view']);
    grant('SEC_SUPERVISOR', 'inward', ['view', 'verify', 'print']);
    grant('SEC_SUPERVISOR', 'outward', ['view', 'verify', 'approve', 'reject', 'print']);
    grant('SEC_SUPERVISOR', 'returns', ['view']);
    grant('SEC_SUPERVISOR', 'approvals', ['view', 'approve', 'reject']);
    grant('SEC_SUPERVISOR', 'security_gate', ['view', 'verify', 'print']);
    grant('SEC_SUPERVISOR', 'reports', ['view', 'export', 'print']);

    grant('SEC_OPERATOR', 'dashboard', ['view']);
    grant('SEC_OPERATOR', 'assets', ['view']);
    grant('SEC_OPERATOR', 'inward', ['view', 'verify', 'print']);
    grant('SEC_OPERATOR', 'outward', ['view', 'verify', 'print']);
    grant('SEC_OPERATOR', 'returns', ['view']);
    grant('SEC_OPERATOR', 'security_gate', ['view', 'verify', 'print']);

    for (const mod of ['dashboard', 'assets', 'inward', 'outward', 'returns', 'repairs', 'transfers', 'vendors', 'reports', 'audit_trail']) {
      grant('MGMT_AUDITOR', mod, ['view', 'export', 'print']);
    }

    if (rpRows.length > 0) {
      await supa.from('role_permissions').upsert(rpRows, { onConflict: 'role_id,permission_id', ignoreDuplicates: true });
    }
  }

  // 3. System Settings & Prefixes
  await upsertSimple(
    supa,
    'system_settings',
    [
      { setting_key: 'hospital_name', setting_value: 'Haria L G Rotary Hospital', description: 'Official institution name' },
      { setting_key: 'hospital_address', setting_value: 'GIDC Industrial Area, Vapi, Gujarat 396195', description: 'Hospital campus address' },
      { setting_key: 'hospital_contact', setting_value: '+91 260 240 1100 | biomedical@rotaryhospital.org', description: 'Hospital administrative contact' },
      { setting_key: 'app_name', setting_value: 'HAM-GPMS', description: 'Application short name' },
      { setting_key: 'financial_year', setting_value: '2026-27', description: 'Active financial year for pass numbering' },
      { setting_key: 'date_format', setting_value: 'DD-MM-YYYY', description: 'Default date display format' },
      { setting_key: 'timezone', setting_value: 'Asia/Kolkata', description: 'Operational timezone' },
      { setting_key: 'currency_symbol', setting_value: '₹', description: 'Currency symbol' },
      { setting_key: 'asset_code_prefix', setting_value: 'HLGRH-AST', description: 'Prefix for registered asset codes' },
      { setting_key: 'outward_prefix', setting_value: 'OUT', description: 'Prefix for outward gate passes' },
      { setting_key: 'inward_prefix', setting_value: 'IN', description: 'Prefix for inward gate passes' },
      { setting_key: 'transfer_prefix', setting_value: 'TRF', description: 'Prefix for asset transfers' },
      { setting_key: 'repair_prefix', setting_value: 'REP', description: 'Prefix for repair requests' },
    ],
    'setting_key'
  );

  await upsertSimple(
    supa,
    'gate_pass_prefixes',
    [
      { module: 'OUTWARD', prefix: 'OUT', next_sequence: 1, is_active: true },
      { module: 'INWARD', prefix: 'IN', next_sequence: 1, is_active: true },
      { module: 'TRANSFER', prefix: 'TRF', next_sequence: 1, is_active: true },
      { module: 'REPAIR', prefix: 'REP', next_sequence: 1, is_active: true },
    ],
    'module'
  );

  // 4. Departments
  await upsertSimple(supa, 'departments', [
    { code: 'IT', name: 'IT', head_name: 'Rajesh Mehta', description: 'IT Infrastructure, HIS & Networking', location: 'Admin Block - 2nd Floor', contact_number: '0260-2401101', email: 'it@rotaryhospital.org' },
    { code: 'BIO', name: 'Biomedical', head_name: 'Dr. Sneha Kulkarni', description: 'Biomedical Engineering & Life Support', location: 'Biomedical Wing - Ground Floor', contact_number: '0260-2401102', email: 'biomedical@rotaryhospital.org' },
    { code: 'MNT', name: 'Maintenance', head_name: 'Suresh Patel', description: 'Electrical, HVAC & Facility Maintenance', location: 'Utility Annex', contact_number: '0260-2401103', email: 'maintenance@rotaryhospital.org' },
    { code: 'ADM', name: 'Administration', head_name: 'Anil Deshmukh', description: 'Hospital Administration & Security', location: 'Main Block - 1st Floor', contact_number: '0260-2401104', email: 'admin@rotaryhospital.org' },
    { code: 'LAB', name: 'Laboratory', head_name: 'Dr. Kavita Shah', description: 'Pathology, Microbiology & Biochemistry', location: 'Diagnostic Wing - 1st Floor', contact_number: '0260-2401105', email: 'lab@rotaryhospital.org' },
    { code: 'RAD', name: 'Radiology', head_name: 'Dr. Vikram Joshi', description: 'CT, MRI, X-Ray & Ultrasound', location: 'Imaging Center - Ground Floor', contact_number: '0260-2401106', email: 'radiology@rotaryhospital.org' },
    { code: 'PHM', name: 'Pharmacy', head_name: 'Manish Desai', description: 'In-Patient & Out-Patient Pharmacy', location: 'Main Lobby - Ground Floor', contact_number: '0260-2401107', email: 'pharmacy@rotaryhospital.org' },
    { code: 'NUR', name: 'Nursing', head_name: 'Matron Sunita Nair', description: 'ICU, NICU, OT & Inpatient Wards', location: 'Clinical Block - 3rd Floor', contact_number: '0260-2401108', email: 'nursing@rotaryhospital.org' },
  ]);

  // 5. Designations & Employee Statuses
  await upsertSimple(supa, 'designations', [
    { code: 'HOD', name: 'Head of Department', description: 'Departmental Head & Primary Approver' },
    { code: 'BME', name: 'Biomedical Engineer', description: 'Medical Equipment Calibration & Maintenance' },
    { code: 'SYS_ENG', name: 'IT Systems Engineer', description: 'Servers, Workstations & Hospital Network' },
    { code: 'MNT_SUP', name: 'Maintenance Supervisor', description: 'Facility & Electrical Operations' },
    { code: 'SEC_CHF', name: 'Chief Security Officer', description: 'Gate Control & Physical Movement Audit' },
    { code: 'NS_SUP', name: 'Nursing Superintendent', description: 'Ward & ICU Equipment Custodian' },
    { code: 'MED_SUP', name: 'Medical Superintendent', description: 'Senior Hospital Administrator' },
    { code: 'PUR_MGR', name: 'Purchase Officer', description: 'Procurement & Vendor Management' },
  ]);

  await upsertSimple(supa, 'employee_statuses', [
    { code: 'ACTIVE', name: 'Active', description: 'Currently employed' },
    { code: 'ON_LEAVE', name: 'On Leave', description: 'Extended leave' },
    { code: 'RESIGNED', name: 'Resigned', description: 'Separated from hospital' },
  ]);

  // Load dept & designation maps
  const depts = await supaSelectAll<{ id: string; code: string }>(supa, 'departments');
  const desigs = await supaSelectAll<{ id: string; code: string }>(supa, 'designations');
  const deptByCode = Object.fromEntries(depts.map((d) => [d.code, d.id]));
  const desigByCode = Object.fromEntries(desigs.map((d) => [d.code, d.id]));

  await upsertSimple(
    supa,
    'employees',
    [
      { employee_id: 'HLGRH-101', name: 'Rajesh Mehta', department_id: deptByCode.IT, designation_id: desigByCode.HOD, mobile_number: '9825011101', email: 'rajesh.mehta@rotaryhospital.org', joining_date: '2021-04-12', status: 'Active' },
      { employee_id: 'HLGRH-102', name: 'Dr. Sneha Kulkarni', department_id: deptByCode.BIO, designation_id: desigByCode.BME, mobile_number: '9825011102', email: 'sneha.kulkarni@rotaryhospital.org', joining_date: '2020-08-01', status: 'Active' },
      { employee_id: 'HLGRH-103', name: 'Suresh Patel', department_id: deptByCode.MNT, designation_id: desigByCode.MNT_SUP, mobile_number: '9825011103', email: 'suresh.patel@rotaryhospital.org', joining_date: '2019-02-18', status: 'Active' },
      { employee_id: 'HLGRH-104', name: 'Anil Deshmukh', department_id: deptByCode.ADM, designation_id: desigByCode.MED_SUP, mobile_number: '9825011104', email: 'anil.deshmukh@rotaryhospital.org', joining_date: '2018-06-10', status: 'Active' },
      { employee_id: 'HLGRH-105', name: 'Dr. Kavita Shah', department_id: deptByCode.LAB, designation_id: desigByCode.HOD, mobile_number: '9825011105', email: 'kavita.shah@rotaryhospital.org', joining_date: '2020-11-15', status: 'Active' },
      { employee_id: 'HLGRH-106', name: 'Dr. Vikram Joshi', department_id: deptByCode.RAD, designation_id: desigByCode.HOD, mobile_number: '9825011106', email: 'vikram.joshi@rotaryhospital.org', joining_date: '2019-09-20', status: 'Active' },
      { employee_id: 'HLGRH-107', name: 'Matron Sunita Nair', department_id: deptByCode.NUR, designation_id: desigByCode.NS_SUP, mobile_number: '9825011107', email: 'sunita.nair@rotaryhospital.org', joining_date: '2017-03-05', status: 'Active' },
      { employee_id: 'HLGRH-108', name: 'Mahesh Solanki', department_id: deptByCode.ADM, designation_id: desigByCode.SEC_CHF, mobile_number: '9825011108', email: 'mahesh.solanki@rotaryhospital.org', joining_date: '2022-01-10', status: 'Active' },
    ],
    'employee_id'
  );

  // 6. Buildings, Floors, Rooms, Locations
  await upsertSimple(supa, 'buildings', [
    { code: 'BLD-MAIN', name: 'Main Hospital Block', description: 'IPD, ICU, OT & Administration' },
    { code: 'BLD-DIAG', name: 'Diagnostic & Imaging Wing', description: 'Radiology, Pathology & Biomedical' },
    { code: 'BLD-UTIL', name: 'Utility & Engineering Annex', description: 'HVAC, DG Sets & Maintenance Workshop' },
  ]);
  const blds = await supaSelectAll<{ id: string; code: string }>(supa, 'buildings');
  const bldByCode = Object.fromEntries(blds.map((b) => [b.code, b.id]));

  await upsertSimple(supa, 'floors', [
    { code: 'FL-00', name: 'Ground Floor', building_id: bldByCode['BLD-MAIN'], description: 'Emergency, OPD & Radiology' },
    { code: 'FL-01', name: 'First Floor', building_id: bldByCode['BLD-MAIN'], description: 'Administration, Pharmacy & Pathology' },
    { code: 'FL-02', name: 'Second Floor', building_id: bldByCode['BLD-MAIN'], description: 'IT Server Room & Modular OT Complex' },
    { code: 'FL-03', name: 'Third Floor', building_id: bldByCode['BLD-MAIN'], description: 'ICU, NICU & General Wards' },
  ]);
  const flrs = await supaSelectAll<{ id: string; code: string }>(supa, 'floors');
  const flrByCode = Object.fromEntries(flrs.map((f) => [f.code, f.id]));

  await upsertSimple(supa, 'rooms', [
    { code: 'RM-ICU1', name: 'ICU Bay 1', floor_id: flrByCode['FL-03'], description: '16-bed Critical Care Unit' },
    { code: 'RM-SRV', name: 'Central Server Room', floor_id: flrByCode['FL-02'], description: 'Data Center & Core Switches' },
    { code: 'RM-RAD', name: 'CT & MRI Suite', floor_id: flrByCode['FL-00'], description: 'Shielded Diagnostic Imaging Bay' },
  ]);

  await upsertSimple(supa, 'locations', [
    { code: 'LOC-ICU', name: 'ICU Critical Care Bay', building_id: bldByCode['BLD-MAIN'], floor_id: flrByCode['FL-03'], department_id: deptByCode.NUR, room_number: '301', description: 'Ventilators & Patient Monitors' },
    { code: 'LOC-SRV', name: 'Central IT Data Center', building_id: bldByCode['BLD-MAIN'], floor_id: flrByCode['FL-02'], department_id: deptByCode.IT, room_number: '204', description: 'HIS Servers, Firewall & Core Rack' },
    { code: 'LOC-BIO', name: 'Biomedical Calibration Lab', building_id: bldByCode['BLD-DIAG'], floor_id: flrByCode['FL-00'], department_id: deptByCode.BIO, room_number: 'G-12', description: 'Biomedical Testing & Spares' },
    { code: 'LOC-LAB', name: 'Central Pathology Lab', building_id: bldByCode['BLD-DIAG'], floor_id: flrByCode['FL-01'], department_id: deptByCode.LAB, room_number: '108', description: 'Analyzers & Centrifuges' },
    { code: 'LOC-RAD', name: 'Radiology Imaging Suite', building_id: bldByCode['BLD-DIAG'], floor_id: flrByCode['FL-00'], department_id: deptByCode.RAD, room_number: 'G-04', description: 'CT Scanner, Digital X-Ray & USG' },
    { code: 'LOC-PHM', name: 'Main Inpatient Pharmacy', building_id: bldByCode['BLD-MAIN'], floor_id: flrByCode['FL-00'], department_id: deptByCode.PHM, room_number: 'G-02', description: 'Cold Chain & Billing Terminals' },
    { code: 'LOC-MNT', name: 'Engineering & HVAC Bay', building_id: bldByCode['BLD-UTIL'], floor_id: flrByCode['FL-00'], department_id: deptByCode.MNT, room_number: 'U-01', description: 'Chillers, UPS & Electrical Panels' },
    { code: 'LOC-ADM', name: 'Admin & Security Control', building_id: bldByCode['BLD-MAIN'], floor_id: flrByCode['FL-01'], department_id: deptByCode.ADM, room_number: '101', description: 'Main Gate & Admin Office' },
  ]);

  // 7. Vendor Categories & Vendors
  await upsertSimple(supa, 'vendor_categories', [
    { code: 'VC-MED', name: 'Medical & Biomedical OEM', description: 'OEMs & Authorized Biomedical Service Partners' },
    { code: 'VC-IT', name: 'IT & Networking Partner', description: 'Hardware, Server & Software License Vendors' },
    { code: 'VC-FAC', name: 'Facility & Calibration', description: 'HVAC, Electrical & NABL Calibration Labs' },
  ]);
  const vcs = await supaSelectAll<{ id: string; code: string }>(supa, 'vendor_categories');
  const vcByCode = Object.fromEntries(vcs.map((v) => [v.code, v.id]));

  await upsertSimple(supa, 'vendors', [
    { code: 'VND-001', name: 'MedTech Precision Services Pvt. Ltd.', vendor_type: 'OEM Service & Calibration', contact_person: 'Rohan Kulkarni', mobile_number: '9820144501', email: 'service@medtechprecision.in', address: 'Plot 42, MIDC Andheri East', gst_number: '27AABCM1234F1Z5', pan_number: 'AABCM1234F', city: 'Mumbai', state: 'Maharashtra', pincode: '400093', vendor_category_id: vcByCode['VC-MED'] },
    { code: 'VND-002', name: 'Philips Healthcare India Authorized Partner', vendor_type: 'Biomedical OEM', contact_person: 'Deepak Nair', mobile_number: '9820144502', email: 'support@philipspartner.in', address: '304 Solitaire Corporate Park', gst_number: '24AAACP4567G1Z2', pan_number: 'AAACP4567G', city: 'Ahmedabad', state: 'Gujarat', pincode: '380015', vendor_category_id: vcByCode['VC-MED'] },
    { code: 'VND-003', name: 'Apex IT Solutions & Systems', vendor_type: 'IT Hardware & AMC', contact_person: 'Karan Shah', mobile_number: '9820144503', email: 'desk@apexitsystems.in', address: '12 Technopolis Plaza, Ring Road', gst_number: '24AABCA8910H1Z9', pan_number: 'AABCA8910H', city: 'Surat', state: 'Gujarat', pincode: '395002', vendor_category_id: vcByCode['VC-IT'] },
    { code: 'VND-004', name: 'VoltCare Engineering & HVAC Services', vendor_type: 'Facility & Electrical', contact_person: 'Prakash Patel', mobile_number: '9820144504', email: 'ops@voltcare.in', address: 'GIDC Phase II, Vapi', gst_number: '24AABCV5511K1Z1', pan_number: 'AABCV5511K', city: 'Vapi', state: 'Gujarat', pincode: '396195', vendor_category_id: vcByCode['VC-FAC'] },
  ]);

  // 8. Asset Types, Categories & Subcategories
  await upsertSimple(supa, 'asset_types', [
    { code: 'FIXED', name: 'Fixed Asset', description: 'Capital medical, IT, electrical, and infrastructure equipment' },
    { code: 'TANGIBLE', name: 'Tangible Asset', description: 'Portable devices, tools, instruments, and movable items' },
    { code: 'INTANGIBLE', name: 'Intangible Asset', description: 'Software licenses, HIS modules, and digital IP' },
  ]);
  const ats = await supaSelectAll<{ id: string; code: string }>(supa, 'asset_types');
  const atByCode = Object.fromEntries(ats.map((a) => [a.code, a.id]));

  await upsertSimple(supa, 'asset_categories', [
    { code: 'MED', name: 'Medical Equipment', asset_type_id: atByCode.FIXED, description: 'Clinical patient care & critical care equipment' },
    { code: 'BIO', name: 'Biomedical Equipment', asset_type_id: atByCode.FIXED, description: 'Infusion pumps, monitors, ventilators & defibrillators' },
    { code: 'IT', name: 'IT Equipment', asset_type_id: atByCode.FIXED, description: 'Workstations, printers & hospital terminals' },
    { code: 'SRV', name: 'Computers and Servers', asset_type_id: atByCode.FIXED, description: 'Rack servers, storage arrays & HIS nodes' },
    { code: 'NET', name: 'Networking Equipment', asset_type_id: atByCode.FIXED, description: 'Core switches, firewalls & access points' },
    { code: 'LAB', name: 'Laboratory Equipment', asset_type_id: atByCode.FIXED, description: 'Analyzers, centrifuges & biosafety cabinets' },
    { code: 'RAD', name: 'Radiology Equipment', asset_type_id: atByCode.FIXED, description: 'CT, MRI, X-Ray & ultrasound machines' },
    { code: 'ELC', name: 'Electrical Equipment', asset_type_id: atByCode.FIXED, description: 'UPS, DG sets & voltage stabilizers' },
    { code: 'FRN', name: 'Furniture', asset_type_id: atByCode.FIXED, description: 'ICU beds, OT tables & medical cabinets' },
    { code: 'PRT', name: 'Portable Devices', asset_type_id: atByCode.TANGIBLE, description: 'Handheld pulse oximeters, glucometers & tablets' },
    { code: 'SWL', name: 'Software Licenses', asset_type_id: atByCode.INTANGIBLE, description: 'HIS, PACS, OS & cybersecurity subscriptions' },
  ]);
  const acs = await supaSelectAll<{ id: string; code: string }>(supa, 'asset_categories');
  const acByCode = Object.fromEntries(acs.map((a) => [a.code, a.id]));

  await upsertSimple(supa, 'asset_subcategories', [
    { code: 'SUB-MON', name: 'Multiparameter Patient Monitors', parent_category_id: acByCode.BIO, description: 'ICU bedside telemetry & SpO2 monitors' },
    { code: 'SUB-VNT', name: 'ICU Ventilators', parent_category_id: acByCode.MED, description: 'Invasive and non-invasive life support ventilators' },
    { code: 'SUB-INF', name: 'Syringe & Infusion Pumps', parent_category_id: acByCode.BIO, description: 'Precision IV drug delivery pumps' },
    { code: 'SUB-SRV', name: 'Enterprise Rack Servers', parent_category_id: acByCode.SRV, description: 'HIS & PACS compute servers' },
    { code: 'SUB-WS', name: 'Clinical Workstations', parent_category_id: acByCode.IT, description: 'Nursing station & billing desktops' },
    { code: 'SUB-ANL', name: 'Biochemistry Analyzers', parent_category_id: acByCode.LAB, description: 'Automated lab analyzers' },
    { code: 'SUB-IMG', name: 'Digital Imaging Systems', parent_category_id: acByCode.RAD, description: 'CT, X-Ray & USG consoles' },
    { code: 'SUB-UPS', name: 'Online Medical UPS', parent_category_id: acByCode.ELC, description: 'Critical power backup units' },
    { code: 'SUB-HIS', name: 'Hospital Information System (HIS)', parent_category_id: acByCode.SWL, description: 'Core clinical & billing software licenses' },
  ]);

  // 9. Conditions, Statuses, Movement & Lookup Masters
  await upsertSimple(supa, 'asset_conditions', [
    { code: 'NEW', name: 'New', description: 'Brand new factory sealed' },
    { code: 'EXC', name: 'Excellent', description: 'Optimal calibrated performance' },
    { code: 'GOOD', name: 'Good', description: 'Standard working order' },
    { code: 'AVG', name: 'Average', description: 'Functional with minor wear' },
    { code: 'DMG', name: 'Damaged', description: 'Physically damaged' },
    { code: 'NFN', name: 'Non-Functional', description: 'Requires troubleshooting' },
    { code: 'UREP', name: 'Under Repair', description: 'Currently undergoing repair' },
  ]);

  await upsertSimple(supa, 'asset_statuses', [
    { code: 'ACT', name: 'Active', description: 'In active hospital service' },
    { code: 'UREP', name: 'Under Repair', description: 'Sent or queued for repair' },
    { code: 'OUT', name: 'Outside Hospital', description: 'Dispatched outside campus via outward gate pass' },
    { code: 'DMG', name: 'Damaged', description: 'Damaged and quarantined' },
    { code: 'SCR', name: 'Scrapped', description: 'Decommissioned scrap' },
    { code: 'DSP', name: 'Disposed', description: 'Disposed per biomedical norms' },
    { code: 'LOST', name: 'Lost', description: 'Missing / under investigation' },
    { code: 'TRF', name: 'Transferred', description: 'Transferred between departments' },
    { code: 'INACT', name: 'Inactive', description: 'Standby or retired' },
    { code: 'PND_DISP', name: 'Pending Disposal Approval', description: 'Awaiting administrative/management approval for permanent disposal or movement' },
    { code: 'APP_DISP', name: 'Approved for Disposal', description: 'Approved for permanent disposal, sale, donation, or write-off; awaiting gate dispatch' },
    { code: 'PERM_DISP', name: 'Permanently Dispatched', description: 'Physically dispatched outside hospital on a Non-Returnable gate pass' },
    { code: 'DONATED', name: 'Donated', description: 'Permanently donated to an external institution with audit trail preserved' },
    { code: 'SOLD', name: 'Sold', description: 'Permanently sold / auctioned with audit trail preserved' },
    { code: 'WRITEOFF', name: 'Written Off', description: 'Written off from active clinical service with historical record preserved' },
  ]);

  await upsertSimple(supa, 'inward_types', [
    { code: 'NEW_PUR', name: 'New Purchase', description: 'Direct procurement against PO/Invoice' },
    { code: 'VND_DEL', name: 'Vendor Delivery', description: 'Vendor consignment delivery' },
    { code: 'REP_RET', name: 'Repaired Asset Received', description: 'Return of repaired asset against Outward Pass' },
    { code: 'AMC_RET', name: 'AMC Equipment Received', description: 'Return after AMC preventive maintenance' },
    { code: 'CAL_RET', name: 'Calibration Equipment Received', description: 'Return after NABL calibration' },
    { code: 'WAR_REP', name: 'Warranty Replacement', description: 'OEM warranty replacement receipt' },
    { code: 'DEMO', name: 'Equipment Demonstration', description: 'Vendor demo equipment entry' },
    { code: 'TMP_RET', name: 'Temporary Return', description: 'Return from temporary loan' },
    { code: 'OTHER', name: 'Other', description: 'Miscellaneous inward receipt' },
  ]);

  await upsertSimple(supa, 'outward_purposes', [
    { code: 'REPAIR', name: 'Repair', requires_return: true, description: 'External repair at vendor facility' },
    { code: 'AMC', name: 'AMC Service', requires_return: true, description: 'Scheduled AMC servicing' },
    { code: 'CAL', name: 'Calibration', requires_return: true, description: 'NABL / OEM calibration' },
    { code: 'WARRANTY', name: 'Warranty Claim', requires_return: true, description: 'OEM warranty service or replacement' },
    { code: 'REPLACE', name: 'Replacement', requires_return: true, description: 'Hardware swap or replacement' },
    { code: 'INSPECT', name: 'Vendor Inspection', requires_return: true, description: 'Technical inspection outside premises' },
    { code: 'DEMO', name: 'Demonstration', requires_return: true, description: 'Return of demonstration unit' },
    { code: 'LOAN', name: 'Temporary Loan', requires_return: true, description: 'Temporary inter-unit loan' },
    { code: 'EXT_TEST', name: 'External Testing', requires_return: true, description: 'Lab or regulatory testing' },
    { code: 'CONSUMABLE', name: 'Consumable Supply', requires_return: false, description: 'Non-returnable consumable or cartridge supply/replacement' },
    { code: 'PERM_TRF', name: 'Permanent Transfer', requires_return: false, description: 'Permanent external inter-hospital or partner transfer' },
    { code: 'DONATION', name: 'Donation', requires_return: false, description: 'Charitable donation of hospital equipment or consumables' },
    { code: 'SALE', name: 'Sale', requires_return: false, description: 'Sale or buyback of old equipment/scrap' },
    { code: 'SCRAP', name: 'Scrap', requires_return: false, description: 'Permanent scrap movement after condemnation' },
    { code: 'DISPOSAL', name: 'Disposal', requires_return: false, description: 'Bio-medical or e-waste permanent disposal' },
    { code: 'WRITEOFF', name: 'Write-off', requires_return: false, description: 'Asset write-off and permanent removal' },
    { code: 'REPL_EXCH', name: 'Replacement Exchange', requires_return: false, description: 'Non-returnable old unit surrendered in vendor exchange' },
    { code: 'PERM_EXT', name: 'Permanent External Movement', requires_return: false, description: 'Other permanent non-returnable movement' },
    { code: 'OTHER', name: 'Other', requires_return: false, description: 'Other authorized outward movement' },
  ]);

  await upsertSimple(supa, 'repair_statuses', [
    { code: 'LOGGED', name: 'Logged', description: 'Repair ticket created' },
    { code: 'QUOTED', name: 'Quotation Received', description: 'Vendor cost quotation under review' },
    { code: 'APPROVED', name: 'Approved for Repair', description: 'Approved for external or internal repair' },
    { code: 'IN_PROG', name: 'In Progress', description: 'Undergoing repair' },
    { code: 'DISPATCHED', name: 'Sent to Vendor', description: 'Dispatched via Outward Gate Pass' },
    { code: 'COMPLETED', name: 'Completed', description: 'Repaired, tested and returned' },
    { code: 'CLOSED', name: 'Closed', description: 'Verified and closed' },
  ]);

  await upsertSimple(supa, 'transfer_reasons', [
    { code: 'EXP', name: 'Department Expansion', description: 'New ward or ICU bed expansion' },
    { code: 'REALLOC', name: 'Resource Reallocation', description: 'Balancing equipment utilization' },
    { code: 'UPGRADE', name: 'Department Upgrade', description: 'Replacement with newer model' },
    { code: 'TEMP', name: 'Temporary Clinical Need', description: 'Short-term clinical support' },
  ]);

  await upsertSimple(supa, 'rejection_reasons', [
    { code: 'DMG_TRANSIT', name: 'Damaged in Transit' },
    { code: 'WRONG_SPEC', name: 'Wrong Specification / Model' },
    { code: 'UNAUTH', name: 'Unapproved Outward Request' },
    { code: 'QTY_MISMATCH', name: 'Quantity Mismatch at Gate' },
  ]);

  await upsertSimple(supa, 'cancellation_reasons', [
    { code: 'DUP', name: 'Duplicate Entry' },
    { code: 'NO_LONGER', name: 'Requirement Cancelled' },
    { code: 'VENDOR_CHG', name: 'Vendor Changed' },
  ]);

  await upsertSimple(supa, 'document_types', [
    { code: 'INV', name: 'Tax Invoice' },
    { code: 'CHLN', name: 'Delivery Challan' },
    { code: 'QUOT', name: 'Vendor Quotation' },
    { code: 'CAL_CERT', name: 'Calibration Certificate' },
    { code: 'WAR_CARD', name: 'Warranty Card' },
  ]);

  await upsertSimple(supa, 'transport_types', [
    { code: 'COURIER', name: 'Courier / Logistics' },
    { code: 'VND_VAN', name: 'Vendor Service Van' },
    { code: 'HOSP_VEH', name: 'Hospital Vehicle' },
    { code: 'HAND', name: 'Hand Carry by Authorized Engineer' },
  ]);

  await upsertSimple(supa, 'measurement_units', [
    { code: 'NOS', name: 'Nos' },
    { code: 'SET', name: 'Set' },
    { code: 'UNIT', name: 'Unit' },
    { code: 'LIC', name: 'License' },
    { code: 'BOX', name: 'Box' },
  ]);

  await upsertSimple(supa, 'notification_types', [
    { code: 'APPROVAL', name: 'Approval Alert' },
    { code: 'OVERDUE', name: 'Overdue Return Alert' },
    { code: 'PARTIAL', name: 'Partial Return Alert' },
    { code: 'EXPIRY', name: 'AMC / Warranty Expiry' },
  ]);

  await upsertSimple(supa, 'approval_statuses', [
    { code: 'PENDING', name: 'Pending Approval' },
    { code: 'IN_REVIEW', name: 'In Review' },
    { code: 'APPROVED', name: 'Approved' },
    { code: 'REJECTED', name: 'Rejected' },
    { code: 'SENT_BACK', name: 'Sent Back' },
  ]);

  await upsertSimple(supa, 'financial_years', [
    { code: 'FY26-27', name: '2026-27', start_date: '2026-04-01', end_date: '2027-03-31', is_current: true },
  ]);

  // 10. Default Approval Workflows if empty
  const { count: wfCount } = await supa.from('approval_workflows').select('*', { count: 'exact', head: true });
  if (!wfCount || wfCount === 0) {
    const roles = await supaSelectAll<{ id: string; code: string }>(supa, 'roles');
    const roleByCode = Object.fromEntries(roles.map((r) => [r.code, r.id]));

    const wfOutId = crypto.randomUUID();
    await supa.from('approval_workflows').insert({
      id: wfOutId,
      workflow_name: 'Standard Hospital Outward Gate Pass Workflow',
      movement_type: 'Outward',
      is_active: true,
    });
    const outSteps = [
      [1, 'DEPT_HOD'],
      [2, 'BIOMED_DEPT'],
      [3, 'ADMIN_DEPT'],
      [4, 'SEC_SUPERVISOR'],
      [5, 'SEC_OPERATOR'],
    ] as const;
    await supa.from('approval_steps').insert(
      outSteps
        .filter(([, rc]) => Boolean(roleByCode[rc]))
        .map(([seq, rc]) => ({
          id: crypto.randomUUID(),
          workflow_id: wfOutId,
          approval_level: seq,
          approver_role_id: roleByCode[rc],
          sequence_number: seq,
          is_mandatory: true,
          is_active: true,
        }))
    );

    const wfInId = crypto.randomUUID();
    await supa.from('approval_workflows').insert({
      id: wfInId,
      workflow_name: 'Standard Hospital Inward Verification Workflow',
      movement_type: 'Inward',
      is_active: true,
    });
    const inSteps = [
      [1, 'SEC_OPERATOR'],
      [2, 'DEPT_HOD'],
      [3, 'BIOMED_DEPT'],
    ] as const;
    await supa.from('approval_steps').insert(
      inSteps
        .filter(([, rc]) => Boolean(roleByCode[rc]))
        .map(([seq, rc]) => ({
          id: crypto.randomUUID(),
          workflow_id: wfInId,
          approval_level: seq,
          approver_role_id: roleByCode[rc],
          sequence_number: seq,
          is_mandatory: true,
          is_active: true,
        }))
    );
  }

  // 11. Seed Email Notification Rules & Templates (safe if migration 006 is applied)
  await supa
    .from('email_notification_rules')
    .upsert(DEFAULT_EMAIL_RULES, { onConflict: 'event_key', ignoreDuplicates: true })
    .then(() => null, () => null);
  await supa
    .from('email_templates')
    .upsert(
      DEFAULT_EMAIL_TEMPLATES.map((t) => ({ ...t, is_active: true })),
      { onConflict: 'template_key', ignoreDuplicates: true }
    )
    .then(() => null, () => null);
}

export async function supaSeedOperationalHospitalData(
  supa: SupabaseClient,
  superAdminId: string
): Promise<void> {
  const { count: assetCount } = await supa.from('assets').select('*', { count: 'exact', head: true });
  if (assetCount && assetCount > 0) return;

  const [depts, locs, vendors, types, cats, subs, conds, stats, emps, outPurps, inTypes, repStats] = await Promise.all([
    supaSelectAll<{ id: string; code: string }>(supa, 'departments'),
    supaSelectAll<{ id: string; code: string }>(supa, 'locations'),
    supaSelectAll<{ id: string; code: string }>(supa, 'vendors'),
    supaSelectAll<{ id: string; code: string }>(supa, 'asset_types'),
    supaSelectAll<{ id: string; code: string }>(supa, 'asset_categories'),
    supaSelectAll<{ id: string; code: string }>(supa, 'asset_subcategories'),
    supaSelectAll<{ id: string; code: string }>(supa, 'asset_conditions'),
    supaSelectAll<{ id: string; code: string }>(supa, 'asset_statuses'),
    supaSelectAll<{ id: string; employee_id: string }>(supa, 'employees'),
    supaSelectAll<{ id: string; code: string }>(supa, 'outward_purposes'),
    supaSelectAll<{ id: string; code: string }>(supa, 'inward_types'),
    supaSelectAll<{ id: string; code: string }>(supa, 'repair_statuses'),
  ]);

  const m = <T extends { id: string }>(arr: T[], k: keyof T) =>
    Object.fromEntries(arr.map((x) => [String(x[k]), x.id]));

  const dM = m(depts, 'code');
  const lM = m(locs, 'code');
  const vM = m(vendors, 'code');
  const tM = m(types, 'code');
  const cM = m(cats, 'code');
  const sM = m(subs, 'code');
  const condM = m(conds, 'code');
  const statM = m(stats, 'code');
  const eM = m(emps, 'employee_id');
  const opM = m(outPurps, 'code');
  const itM = m(inTypes, 'code');
  const rsM = m(repStats, 'code');

  const sampleAssets = [
    {
      uid: 'AST-2026-0001', code: 'HLGRH-AST-0001', name: 'Philips IntelliVue MX700 Patient Monitor (Batch)',
      cat: cM.BIO, sub: sM['SUB-MON'], type: tM.FIXED, desc: 'Multi-parameter ICU patient monitoring units with ECG, NIBP, SpO2',
      mfg: 'Philips Healthcare', model: 'IntelliVue MX700', sn: 'PHI-MX700-BATCH-40', qty: 40, unit: 'Nos',
      pDate: '2024-05-14', cost: 4800000, inv: 'INV/PHI/24-25/119', wStart: '2024-05-14', wEnd: '2026-05-14',
      aStart: '2026-05-15', aEnd: '2027-05-14', vendor: vM['VND-002'], dept: dM.BIO, loc: lM['LOC-ICU'],
      emp: eM['HLGRH-102'], cond: condM.GOOD, stat: statM.OUT,
    },
    {
      uid: 'AST-2026-0002', code: 'HLGRH-AST-0002', name: 'Drager Evita V600 ICU Ventilator',
      cat: cM.MED, sub: sM['SUB-VNT'], type: tM.FIXED, desc: 'Critical care mechanical ventilator with neonatal/adult module',
      mfg: 'Drager Medical', model: 'Evita V600', sn: 'DRG-V600-88412', qty: 1, unit: 'Unit',
      pDate: '2025-01-20', cost: 1650000, inv: 'INV/MED/24-25/402', wStart: '2025-01-20', wEnd: '2027-01-20',
      aStart: '2027-01-21', aEnd: '2028-01-20', vendor: vM['VND-001'], dept: dM.NUR, loc: lM['LOC-ICU'],
      emp: eM['HLGRH-107'], cond: condM.EXC, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0003', code: 'HLGRH-AST-0003', name: 'B.Braun Perfusor Space Syringe Pump (Batch)',
      cat: cM.BIO, sub: sM['SUB-INF'], type: tM.FIXED, desc: 'Precision volumetric infusion pumps for ICU & OT',
      mfg: 'B.Braun', model: 'Perfusor Space', sn: 'BBR-INF-2025-24', qty: 24, unit: 'Nos',
      pDate: '2024-09-10', cost: 1440000, inv: 'INV/MED/24-25/291', wStart: '2024-09-10', wEnd: '2026-09-10',
      aStart: '2026-09-11', aEnd: '2027-09-10', vendor: vM['VND-001'], dept: dM.BIO, loc: lM['LOC-BIO'],
      emp: eM['HLGRH-102'], cond: condM.GOOD, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0004', code: 'HLGRH-AST-0004', name: 'Dell PowerEdge R750 HIS Primary Server',
      cat: cM.SRV, sub: sM['SUB-SRV'], type: tM.FIXED, desc: 'Dual Xeon Gold rack server hosting Hospital Information System',
      mfg: 'Dell Technologies', model: 'PowerEdge R750', sn: 'DELL-R750-IND9921', qty: 1, unit: 'Unit',
      pDate: '2025-03-04', cost: 920000, inv: 'INV/APEX/24-25/881', wStart: '2025-03-04', wEnd: '2028-03-04',
      aStart: '2025-03-04', aEnd: '2028-03-04', vendor: vM['VND-003'], dept: dM.IT, loc: lM['LOC-SRV'],
      emp: eM['HLGRH-101'], cond: condM.EXC, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0005', code: 'HLGRH-AST-0005', name: 'Cobas c311 Biochemistry Auto-Analyzer',
      cat: cM.LAB, sub: sM['SUB-ANL'], type: tM.FIXED, desc: 'Automated clinical chemistry analyzer for Central Pathology',
      mfg: 'Roche Diagnostics', model: 'Cobas c311', sn: 'RCH-C311-55219', qty: 1, unit: 'Unit',
      pDate: '2023-11-12', cost: 2450000, inv: 'INV/MED/23-24/712', wStart: '2023-11-12', wEnd: '2025-11-12',
      aStart: '2025-11-13', aEnd: '2026-12-30', vendor: vM['VND-001'], dept: dM.LAB, loc: lM['LOC-LAB'],
      emp: eM['HLGRH-105'], cond: condM.UREP, stat: statM.UREP,
    },
    {
      uid: 'AST-2026-0006', code: 'HLGRH-AST-0006', name: 'GE Optima CT660 64-Slice CT Console',
      cat: cM.RAD, sub: sM['SUB-IMG'], type: tM.FIXED, desc: 'Radiology diagnostic imaging acquisition workstation',
      mfg: 'GE Healthcare', model: 'Optima CT660', sn: 'GE-CT660-77301', qty: 1, unit: 'Unit',
      pDate: '2023-07-08', cost: 18500000, inv: 'INV/GE/23-24/091', wStart: '2023-07-08', wEnd: '2025-07-08',
      aStart: '2025-07-09', aEnd: '2027-07-08', vendor: vM['VND-002'], dept: dM.RAD, loc: lM['LOC-RAD'],
      emp: eM['HLGRH-106'], cond: condM.EXC, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0007', code: 'HLGRH-AST-0007', name: 'APC Symmetra PX 40kVA Medical Online UPS',
      cat: cM.ELC, sub: sM['SUB-UPS'], type: tM.FIXED, desc: 'Redundant critical power backup for OT & ICU wings',
      mfg: 'Schneider Electric', model: 'Symmetra PX 40kVA', sn: 'APC-PX40-44109', qty: 1, unit: 'Unit',
      pDate: '2024-02-19', cost: 1180000, inv: 'INV/VLT/23-24/309', wStart: '2024-02-19', wEnd: '2026-02-19',
      aStart: '2026-02-20', aEnd: '2027-02-19', vendor: vM['VND-004'], dept: dM.MNT, loc: lM['LOC-MNT'],
      emp: eM['HLGRH-103'], cond: condM.GOOD, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0008', code: 'HLGRH-AST-0008', name: 'Portable Fingertip Pulse Oximeter Kit',
      cat: cM.PRT, sub: sM['SUB-MON'], type: tM.TANGIBLE, desc: 'Portable ward triage pulse oximetry kits',
      mfg: 'Masimo', model: 'Rad-57', sn: 'MAS-R57-1092', qty: 15, unit: 'Nos',
      pDate: '2025-06-01', cost: 225000, inv: 'INV/MED/25-26/045', wStart: '2025-06-01', wEnd: '2027-06-01',
      aStart: null, aEnd: null, vendor: vM['VND-001'], dept: dM.PHM, loc: lM['LOC-PHM'],
      emp: eM['HLGRH-107'], cond: condM.EXC, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0009', code: 'HLGRH-AST-0009', name: 'HP ProDesk 600 G9 Pharmacy Billing Terminals',
      cat: cM.IT, sub: sM['SUB-WS'], type: tM.FIXED, desc: 'Desktop workstations with barcode scanners for Pharmacy',
      mfg: 'HP Inc.', model: 'ProDesk 600 G9', sn: 'HP-PD600-33210', qty: 8, unit: 'Nos',
      pDate: '2025-04-11', cost: 520000, inv: 'INV/APEX/25-26/118', wStart: '2025-04-11', wEnd: '2028-04-11',
      aStart: null, aEnd: null, vendor: vM['VND-003'], dept: dM.PHM, loc: lM['LOC-PHM'],
      emp: eM['HLGRH-101'], cond: condM.EXC, stat: statM.ACT,
    },
    {
      uid: 'AST-2026-0010', code: 'HLGRH-AST-0010', name: 'Enterprise HIS & PACS Concurrent License Suite',
      cat: cM.SWL, sub: sM['SUB-HIS'], type: tM.INTANGIBLE, desc: 'Hospital-wide clinical EMR, Pharmacy, Lab & DICOM PACS annual license',
      mfg: 'Apex HealthSoft', model: 'Enterprise Suite v8', sn: 'LIC-HIS-2026-001', qty: 120, unit: 'License',
      pDate: '2026-04-01', cost: 1850000, inv: 'INV/APEX/26-27/003', wStart: '2026-04-01', wEnd: '2027-03-31',
      aStart: '2026-04-01', aEnd: '2027-03-31', vendor: vM['VND-003'], dept: dM.IT, loc: lM['LOC-SRV'],
      emp: eM['HLGRH-101'], cond: condM.EXC, stat: statM.ACT,
    },
  ];

  const assetIds: Record<string, string> = {};
  const assetInserts = sampleAssets.map((a) => {
    const id = crypto.randomUUID();
    assetIds[a.code] = id;
    return {
      id,
      asset_uid: a.uid,
      asset_code: a.code,
      asset_name: a.name,
      category_id: a.cat,
      subcategory_id: a.sub ?? null,
      asset_type_id: a.type,
      description: a.desc,
      manufacturer: a.mfg,
      model_number: a.model,
      serial_number: a.sn,
      barcode: a.code,
      qr_code_payload: JSON.stringify({
        system: 'HAM-GPMS',
        hospital: 'Haria L G Rotary Hospital',
        asset_uid: a.uid,
        asset_code: a.code,
        serial_number: a.sn,
      }),
      quantity: a.qty,
      unit: a.unit,
      purchase_date: a.pDate,
      purchase_cost: a.cost,
      invoice_number: a.inv,
      warranty_start_date: a.wStart,
      warranty_end_date: a.wEnd,
      amc_start_date: a.aStart,
      amc_end_date: a.aEnd,
      vendor_id: a.vendor,
      current_department_id: a.dept,
      current_location_id: a.loc ?? null,
      assigned_employee_id: a.emp ?? null,
      condition_id: a.cond,
      status_id: a.stat,
      created_by: superAdminId,
    };
  });
  await supa.from('assets').insert(assetInserts);

  await supa.from('software_licenses').insert({
    id: crypto.randomUUID(),
    asset_id: assetIds['HLGRH-AST-0010'],
    software_name: 'Apex Enterprise HIS + DICOM PACS',
    license_key_masked: 'HLGRH-XXXX-XXXX-8842',
    license_type: 'Annual Enterprise Subscription',
    seats_total: 120,
    seats_used: 98,
    renewal_date: '2027-03-31',
    vendor_id: vM['VND-003'],
    department_id: dM.IT,
    status: 'Active',
  });

  await supa.from('asset_custody').insert([
    { id: crypto.randomUUID(), asset_id: assetIds['HLGRH-AST-0001'], department_id: dM.BIO, employee_id: eM['HLGRH-102'], location_id: lM['LOC-ICU'], assignment_date: '2024-05-15', acknowledged: true, acknowledged_at: nowIsoIst(), is_current: true, remarks: 'Biomedical ICU Batch Custody', created_by: superAdminId },
    { id: crypto.randomUUID(), asset_id: assetIds['HLGRH-AST-0002'], department_id: dM.NUR, employee_id: eM['HLGRH-107'], location_id: lM['LOC-ICU'], assignment_date: '2025-01-21', acknowledged: true, acknowledged_at: nowIsoIst(), is_current: true, remarks: 'ICU Ventilator Bed-01', created_by: superAdminId },
    { id: crypto.randomUUID(), asset_id: assetIds['HLGRH-AST-0004'], department_id: dM.IT, employee_id: eM['HLGRH-101'], location_id: lM['LOC-SRV'], assignment_date: '2025-03-05', acknowledged: true, acknowledged_at: nowIsoIst(), is_current: true, remarks: 'Primary HIS Server Custody', created_by: superAdminId },
  ]);

  // Partial Return Reconciliation Seed (40 -> 20 -> 10 -> 10 pending)
  const out1Id = crypto.randomUUID();
  const out1No = await supaGenerateDocumentNumber(supa, 'OUTWARD');
  await supa.from('outward_gate_passes').insert({
    id: out1Id,
    pass_number: out1No,
    request_number: 'REQ-OUT-0001',
    request_date: '2026-11-10',
    outward_date: '2026-11-12',
    requesting_department_id: dM.BIO,
    requested_by: superAdminId,
    vendor_id: vM['VND-002'],
    destination_name: 'Philips Healthcare Calibration Hub',
    destination_address: '304 Solitaire Corporate Park, Ahmedabad',
    contact_person: 'Deepak Nair',
    mobile_number: '9820144502',
    purpose_id: opM.CAL,
    expected_return_date: '2026-12-28',
    vehicle_number: 'GJ-15-AB-4412',
    driver_name: 'Ramesh Yadav',
    driver_mobile: '9879011223',
    challan_number: 'CHL/BIO/2026/019',
    remarks: 'Annual NABL calibration batch of 40 ICU Multiparameter Monitors',
    approval_status: 'Approved & Dispatched',
    approved_by: superAdminId,
    security_verified_by: superAdminId,
    security_verified_at: '2026-11-12T10:30:00Z',
    actual_outward_at: '2026-11-12T10:35:00Z',
    security_remarks: 'Verified 40 sealed monitor boxes leaving Main Gate 1',
    return_status: 'Partially Returned',
  });

  const out1ItemId = crypto.randomUUID();
  await supa.from('outward_gate_pass_items').insert({
    id: out1ItemId,
    outward_pass_id: out1Id,
    asset_id: assetIds['HLGRH-AST-0001'],
    asset_category_id: cM.BIO,
    asset_code: 'HLGRH-AST-0001',
    asset_name: 'Philips IntelliVue MX700 Patient Monitor (Batch)',
    serial_number: 'PHI-MX700-BATCH-40',
    quantity_outward: 40,
    quantity_returned: 0, // Trigger increments as inward items are inserted!
    condition_before_outward: 'Good',
    remarks: 'Batch of 40 bedside monitors for calibration',
  });

  // Inward Lot 1: 20 units
  const in1Id = crypto.randomUUID();
  const in1No = await supaGenerateDocumentNumber(supa, 'INWARD');
  await supa.from('inward_gate_passes').insert({
    id: in1Id,
    pass_number: in1No,
    inward_date: '2026-11-24',
    inward_time: '14:20:00',
    inward_type_id: itM.CAL_RET,
    vendor_id: vM['VND-002'],
    contact_details: 'Deepak Nair · 9820144502',
    challan_number: 'DC/PHI/901',
    invoice_number: 'CAL/26/401',
    reference_outward_pass_id: out1Id,
    receiving_department_id: dM.BIO,
    receiving_location_id: lM['LOC-ICU'],
    received_by: superAdminId,
    security_verified_by: superAdminId,
    security_verified_at: '2026-11-24T14:15:00Z',
    vehicle_number: 'GJ-15-AB-4412',
    driver_name: 'Ramesh Yadav',
    remarks: 'First partial return lot (20 of 40 calibrated monitors)',
    approval_status: 'Verified & Accepted',
  });

  await supa.from('inward_gate_pass_items').insert({
    id: crypto.randomUUID(),
    inward_pass_id: in1Id,
    outward_item_id: out1ItemId,
    asset_id: assetIds['HLGRH-AST-0001'],
    asset_name: 'Philips IntelliVue MX700 Patient Monitor (Batch)',
    serial_number: 'PHI-MX700-01..20',
    quantity_received: 20,
    quantity_accepted: 20,
    quantity_rejected: 0,
    condition_on_return: 'Excellent',
    remarks: 'Lot 1 calibration certificates verified',
  });

  const rt1 = crypto.randomUUID();
  await supa.from('asset_return_transactions').insert({
    id: rt1, outward_pass_id: out1Id, inward_pass_id: in1Id, return_date: '2026-11-24',
    recorded_by: superAdminId, remarks: 'Partial return lot 1: 20 units received',
  });
  await supa.from('asset_return_items').insert({
    id: crypto.randomUUID(), return_transaction_id: rt1, outward_item_id: out1ItemId,
    quantity_returned: 20, quantity_rejected: 0, condition_status: 'Excellent', serial_numbers_reconciled: 'PHI-MX700-01..20',
  });

  // Inward Lot 2: 10 units
  const in2Id = crypto.randomUUID();
  const in2No = await supaGenerateDocumentNumber(supa, 'INWARD');
  await supa.from('inward_gate_passes').insert({
    id: in2Id,
    pass_number: in2No,
    inward_date: '2026-12-05',
    inward_time: '11:45:00',
    inward_type_id: itM.CAL_RET,
    vendor_id: vM['VND-002'],
    contact_details: 'Deepak Nair · 9820144502',
    challan_number: 'DC/PHI/945',
    invoice_number: 'CAL/26/438',
    reference_outward_pass_id: out1Id,
    receiving_department_id: dM.BIO,
    receiving_location_id: lM['LOC-ICU'],
    received_by: superAdminId,
    security_verified_by: superAdminId,
    security_verified_at: '2026-12-05T11:40:00Z',
    vehicle_number: 'GJ-15-CD-1190',
    driver_name: 'Imran Shaikh',
    remarks: 'Second partial return lot (10 of 40 monitors). Remaining 10 pending.',
    approval_status: 'Verified & Accepted',
  });

  await supa.from('inward_gate_pass_items').insert({
    id: crypto.randomUUID(),
    inward_pass_id: in2Id,
    outward_item_id: out1ItemId,
    asset_id: assetIds['HLGRH-AST-0001'],
    asset_name: 'Philips IntelliVue MX700 Patient Monitor (Batch)',
    serial_number: 'PHI-MX700-21..30',
    quantity_received: 10,
    quantity_accepted: 10,
    quantity_rejected: 0,
    condition_on_return: 'Excellent',
    remarks: 'Lot 2 calibrated units received in ICU',
  });

  const rt2 = crypto.randomUUID();
  await supa.from('asset_return_transactions').insert({
    id: rt2, outward_pass_id: out1Id, inward_pass_id: in2Id, return_date: '2026-12-05',
    recorded_by: superAdminId, remarks: 'Partial return lot 2: 10 units received',
  });
  await supa.from('asset_return_items').insert({
    id: crypto.randomUUID(), return_transaction_id: rt2, outward_item_id: out1ItemId,
    quantity_returned: 10, quantity_rejected: 0, condition_status: 'Excellent', serial_numbers_reconciled: 'PHI-MX700-21..30',
  });

  // Outward Pass #2: Overdue Repair Item
  const out2Id = crypto.randomUUID();
  const out2No = await supaGenerateDocumentNumber(supa, 'OUTWARD');
  await supa.from('outward_gate_passes').insert({
    id: out2Id,
    pass_number: out2No,
    request_number: 'REQ-OUT-0002',
    request_date: '2026-11-20',
    outward_date: '2026-11-21',
    requesting_department_id: dM.LAB,
    requested_by: superAdminId,
    vendor_id: vM['VND-001'],
    destination_name: 'MedTech Precision Services Pvt. Ltd.',
    destination_address: 'Plot 42, MIDC Andheri East, Mumbai',
    contact_person: 'Rohan Kulkarni',
    mobile_number: '9820144501',
    purpose_id: opM.REPAIR,
    expected_return_date: '2026-12-01',
    vehicle_number: 'MH-02-EQ-7811',
    driver_name: 'Vikash Mishra',
    driver_mobile: '9821055677',
    challan_number: 'CHL/LAB/2026/007',
    remarks: 'Photometer lamp assembly & board repair',
    approval_status: 'Approved & Dispatched',
    approved_by: superAdminId,
    security_verified_by: superAdminId,
    security_verified_at: '2026-11-21T09:15:00Z',
    actual_outward_at: '2026-11-21T09:20:00Z',
    security_remarks: 'Sealed crate verified at Security Gate',
    return_status: 'Overdue',
  });
  await supa.from('outward_gate_pass_items').insert({
    id: crypto.randomUUID(),
    outward_pass_id: out2Id,
    asset_id: assetIds['HLGRH-AST-0005'],
    asset_category_id: cM.LAB,
    asset_code: 'HLGRH-AST-0005',
    asset_name: 'Cobas c311 Biochemistry Auto-Analyzer',
    serial_number: 'RCH-C311-55219',
    quantity_outward: 1,
    quantity_returned: 0,
    condition_before_outward: 'Non-Functional',
    remarks: 'Sent for photometer repair',
  });

  const rep1Id = crypto.randomUUID();
  const rep1No = await supaGenerateDocumentNumber(supa, 'REPAIR');
  await supa.from('repair_requests').insert({
    id: rep1Id,
    repair_number: rep1No,
    asset_id: assetIds['HLGRH-AST-0005'],
    reported_by: superAdminId,
    vendor_id: vM['VND-001'],
    issue_description: 'Optical photometer calibration error code E-412 during morning QC run',
    quotation_number: 'QTN/MT/2026/891',
    estimated_cost: 42500,
    actual_cost: 0,
    repair_status_id: rsM.DISPATCHED,
    outward_pass_id: out2Id,
    approval_status: 'Approved',
    approved_by: superAdminId,
  });
  await supa.from('repair_history').insert({
    id: crypto.randomUUID(),
    repair_request_id: rep1Id,
    status_name: 'Sent to Vendor',
    notes: `Linked to Outward Gate Pass ${out2No}`,
    updated_by: superAdminId,
  });

  // Outward Pass #3: Pending Approval
  const out3Id = crypto.randomUUID();
  const out3No = await supaGenerateDocumentNumber(supa, 'OUTWARD');
  await supa.from('outward_gate_passes').insert({
    id: out3Id,
    pass_number: out3No,
    request_number: 'REQ-OUT-0003',
    request_date: '2026-12-16',
    outward_date: '2026-12-18',
    requesting_department_id: dM.BIO,
    requested_by: superAdminId,
    vendor_id: vM['VND-001'],
    destination_name: 'MedTech Precision Services Pvt. Ltd.',
    destination_address: 'Plot 42, MIDC Andheri East',
    contact_person: 'Rohan Kulkarni',
    mobile_number: '9820144501',
    purpose_id: opM.REPAIR,
    expected_return_date: '2027-01-05',
    challan_number: 'CHL/BIO/2026/025',
    remarks: 'Scheduled preventive AMC check for 12 Syringe Pumps',
    approval_status: 'Pending Approval',
    return_status: 'Approval Pending',
  });
  await supa.from('outward_gate_pass_items').insert({
    id: crypto.randomUUID(),
    outward_pass_id: out3Id,
    asset_id: assetIds['HLGRH-AST-0003'],
    asset_category_id: cM.BIO,
    asset_code: 'HLGRH-AST-0003',
    asset_name: 'B.Braun Perfusor Space Syringe Pump (Batch)',
    serial_number: 'BBR-INF-2025-24',
    quantity_outward: 12,
    quantity_returned: 0,
    condition_before_outward: 'Good',
  });
  await supa.from('approval_transactions').insert([
    { id: crypto.randomUUID(), module: 'outward_gate_passes', record_id: out3Id, step_sequence: 1, approver_role_name: 'Department HOD', decision: 'Pending' },
    { id: crypto.randomUUID(), module: 'outward_gate_passes', record_id: out3Id, step_sequence: 2, approver_role_name: 'Biomedical Department', decision: 'Pending' },
    { id: crypto.randomUUID(), module: 'outward_gate_passes', record_id: out3Id, step_sequence: 3, approver_role_name: 'Administration Department', decision: 'Pending' },
    { id: crypto.randomUUID(), module: 'outward_gate_passes', record_id: out3Id, step_sequence: 4, approver_role_name: 'Security Supervisor', decision: 'Pending' },
  ]);

  await supaCreateNotification(supa, {
    recipientRole: 'Super Administrator',
    type: 'Overdue Return Alert',
    title: `Overdue Return: ${out2No}`,
    message: 'Cobas c311 Biochemistry Auto-Analyzer expected return date (01-12-2026) has passed.',
    module: 'returns',
    recordId: out2Id,
  });
  await supaCreateNotification(supa, {
    recipientRole: 'Super Administrator',
    type: 'Partial Return Alert',
    title: `Partial Return Balance: ${out1No}`,
    message: '30 of 40 Philips IntelliVue MX700 monitors returned. 10 units remain pending.',
    module: 'returns',
    recordId: out1Id,
  });
  await supaCreateNotification(supa, {
    recipientRole: 'Department HOD',
    type: 'Approval Alert',
    title: `Approval Required: ${out3No}`,
    message: '12 units of B.Braun Perfusor Space requested for outward movement.',
    module: 'approvals',
    recordId: out3Id,
  });

  await supaWriteAuditLog(supa, {
    userId: superAdminId,
    username: 'system',
    action: 'SYSTEM_INITIALIZED',
    module: 'System',
    newValue: { seeded_assets: sampleAssets.length, outward_passes: 3, inward_passes: 2 },
  });
}
