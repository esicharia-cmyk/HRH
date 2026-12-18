import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import { DEFAULT_EMAIL_RULES, DEFAULT_EMAIL_TEMPLATES } from './emailDefaults.ts';
import { isSupabaseConfigured, isVercelRuntime } from './supabaseAdmin.ts';

export type SqlVal = SQLInputValue;

export function toSqlVal(v: unknown): SqlVal {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint') return v;
  if (v instanceof Uint8Array) return v;
  return String(v);
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');

export const UPLOADS_ROOT = UPLOAD_DIR;

let _sqliteDb: DatabaseSync | null = null;

export function getSqliteDb(): DatabaseSync {
  if (_sqliteDb) return _sqliteDb;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const require = createRequire(import.meta.url);
  const { DatabaseSync: SqliteDatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
  _sqliteDb = new SqliteDatabaseSync(path.join(DATA_DIR, 'ham_gpms.sqlite'));
  _sqliteDb.exec('PRAGMA journal_mode = WAL;');
  _sqliteDb.exec('PRAGMA foreign_keys = ON;');
  return _sqliteDb;
}

export const db: DatabaseSync = new Proxy({} as DatabaseSync, {
  get(_target, prop) {
    const inst = getSqliteDb();
    const val = (inst as unknown as Record<PropertyKey, unknown>)[prop];
    return typeof val === 'function' ? val.bind(inst) : val;
  },
});

export function nowIsoIst(): string {
  return new Date().toISOString();
}

export function todayDateIst(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

export function currentTimeIst(): string {
  return new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false });
}

export function initSchemaAndSeeds(): void {
  if (isSupabaseConfigured() || isVercelRuntime()) return;
  getSqliteDb().exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_system INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS permissions (
      id TEXT PRIMARY KEY,
      module TEXT NOT NULL,
      action TEXT NOT NULL,
      description TEXT,
      UNIQUE(module, action)
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
      granted INTEGER NOT NULL DEFAULT 1,
      UNIQUE(role_id, permission_id)
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      head_name TEXT,
      description TEXT,
      location TEXT,
      contact_number TEXT,
      email TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS designations (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS employee_statuses (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      employee_id TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      department_id TEXT REFERENCES departments(id),
      designation_id TEXT REFERENCES designations(id),
      mobile_number TEXT,
      email TEXT,
      joining_date TEXT,
      status TEXT NOT NULL DEFAULT 'Active',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id TEXT PRIMARY KEY,
      employee_id TEXT UNIQUE NOT NULL,
      employee_name TEXT NOT NULL,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      mobile_number TEXT,
      department_id TEXT REFERENCES departments(id),
      designation_id TEXT REFERENCES designations(id),
      role_id TEXT NOT NULL REFERENCES roles(id),
      password_hash TEXT NOT NULL,
      account_status TEXT NOT NULL DEFAULT 'Active',
      password_change_required INTEGER NOT NULL DEFAULT 1,
      account_expiry_date TEXT,
      created_by TEXT REFERENCES profiles(id),
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS login_history (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES profiles(id),
      username TEXT NOT NULL,
      status TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS buildings (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS floors (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      building_id TEXT REFERENCES buildings(id),
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      floor_id TEXT REFERENCES floors(id),
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS locations (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      building_id TEXT REFERENCES buildings(id),
      floor_id TEXT REFERENCES floors(id),
      department_id TEXT REFERENCES departments(id),
      room_number TEXT,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendor_categories (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS vendors (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      vendor_type TEXT NOT NULL,
      contact_person TEXT,
      mobile_number TEXT,
      email TEXT,
      address TEXT,
      gst_number TEXT,
      pan_number TEXT,
      city TEXT,
      state TEXT,
      pincode TEXT,
      vendor_category_id TEXT REFERENCES vendor_categories(id),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_types (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS asset_categories (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      parent_category_id TEXT REFERENCES asset_categories(id),
      asset_type_id TEXT REFERENCES asset_types(id),
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_subcategories (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      parent_category_id TEXT NOT NULL REFERENCES asset_categories(id),
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_conditions (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS asset_statuses (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS inward_types (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS outward_purposes (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      requires_return INTEGER NOT NULL DEFAULT 1,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS repair_statuses (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS transfer_reasons (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS rejection_reasons (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS cancellation_reasons (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS document_types (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS transport_types (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS measurement_units (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS financial_years (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      is_current INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS gate_pass_prefixes (
      id TEXT PRIMARY KEY,
      module TEXT UNIQUE NOT NULL,
      prefix TEXT NOT NULL,
      next_sequence INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS notification_types (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS approval_statuses (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      description TEXT,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      asset_uid TEXT UNIQUE NOT NULL,
      asset_code TEXT UNIQUE NOT NULL,
      asset_name TEXT NOT NULL,
      category_id TEXT NOT NULL REFERENCES asset_categories(id),
      subcategory_id TEXT REFERENCES asset_subcategories(id),
      asset_type_id TEXT NOT NULL REFERENCES asset_types(id),
      description TEXT,
      manufacturer TEXT,
      model_number TEXT,
      serial_number TEXT UNIQUE,
      barcode TEXT UNIQUE,
      qr_code_payload TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'Nos',
      purchase_date TEXT,
      purchase_cost REAL NOT NULL DEFAULT 0,
      invoice_number TEXT,
      warranty_start_date TEXT,
      warranty_end_date TEXT,
      amc_start_date TEXT,
      amc_end_date TEXT,
      vendor_id TEXT REFERENCES vendors(id),
      current_department_id TEXT NOT NULL REFERENCES departments(id),
      current_location_id TEXT REFERENCES locations(id),
      assigned_employee_id TEXT REFERENCES employees(id),
      condition_id TEXT NOT NULL REFERENCES asset_conditions(id),
      status_id TEXT NOT NULL REFERENCES asset_statuses(id),
      photo_path TEXT,
      invoice_path TEXT,
      created_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS software_licenses (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      software_name TEXT NOT NULL,
      license_key_masked TEXT,
      license_type TEXT NOT NULL,
      seats_total INTEGER NOT NULL DEFAULT 1,
      seats_used INTEGER NOT NULL DEFAULT 0,
      renewal_date TEXT,
      vendor_id TEXT REFERENCES vendors(id),
      department_id TEXT REFERENCES departments(id),
      status TEXT NOT NULL DEFAULT 'Active',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_documents (
      id TEXT PRIMARY KEY,
      asset_id TEXT REFERENCES assets(id) ON DELETE CASCADE,
      bucket TEXT NOT NULL,
      file_name TEXT NOT NULL,
      storage_path TEXT NOT NULL,
      mime_type TEXT,
      file_size INTEGER,
      document_type TEXT,
      related_module TEXT,
      related_id TEXT,
      uploaded_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_custody (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      department_id TEXT NOT NULL REFERENCES departments(id),
      employee_id TEXT NOT NULL REFERENCES employees(id),
      location_id TEXT REFERENCES locations(id),
      assignment_date TEXT NOT NULL,
      handover_date TEXT,
      acknowledged INTEGER NOT NULL DEFAULT 0,
      acknowledged_at TEXT,
      is_current INTEGER NOT NULL DEFAULT 1,
      remarks TEXT,
      created_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS outward_gate_passes (
      id TEXT PRIMARY KEY,
      pass_number TEXT UNIQUE NOT NULL,
      request_number TEXT UNIQUE NOT NULL,
      request_date TEXT NOT NULL,
      outward_date TEXT NOT NULL,
      requesting_department_id TEXT NOT NULL REFERENCES departments(id),
      requested_by TEXT NOT NULL REFERENCES profiles(id),
      vendor_id TEXT REFERENCES vendors(id),
      destination_name TEXT NOT NULL,
      destination_address TEXT,
      contact_person TEXT,
      mobile_number TEXT,
      purpose_id TEXT NOT NULL REFERENCES outward_purposes(id),
      expected_return_date TEXT,
      vehicle_number TEXT,
      driver_name TEXT,
      driver_mobile TEXT,
      challan_number TEXT,
      remarks TEXT,
      approval_status TEXT NOT NULL DEFAULT 'Pending Approval',
      current_approval_step INTEGER NOT NULL DEFAULT 1,
      approved_by TEXT REFERENCES profiles(id),
      security_verified_by TEXT REFERENCES profiles(id),
      security_verified_at TEXT,
      actual_outward_at TEXT,
      security_remarks TEXT,
      return_status TEXT NOT NULL DEFAULT 'Approval Pending',
      has_returnable INTEGER NOT NULL DEFAULT 1,
      has_non_returnable INTEGER NOT NULL DEFAULT 0,
      total_returnable_qty REAL NOT NULL DEFAULT 0,
      total_non_returnable_qty REAL NOT NULL DEFAULT 0,
      total_expected_return_qty REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS outward_gate_pass_items (
      id TEXT PRIMARY KEY,
      outward_pass_id TEXT NOT NULL REFERENCES outward_gate_passes(id) ON DELETE CASCADE,
      asset_id TEXT REFERENCES assets(id),
      asset_category_id TEXT REFERENCES asset_categories(id),
      asset_code TEXT,
      asset_name TEXT NOT NULL,
      serial_number TEXT,
      quantity_outward REAL NOT NULL,
      quantity_returned REAL NOT NULL DEFAULT 0,
      condition_before_outward TEXT,
      remarks TEXT,
      movement_classification TEXT NOT NULL DEFAULT 'returnable',
      vendor_id TEXT REFERENCES vendors(id),
      destination_name TEXT,
      purpose_id TEXT REFERENCES outward_purposes(id),
      purpose_name TEXT,
      expected_return_date TEXT,
      expected_return_quantity REAL NOT NULL DEFAULT 0,
      expected_return_remarks TEXT,
      non_returnable_purpose TEXT,
      non_returnable_reason TEXT,
      unit TEXT DEFAULT 'Nos',
      estimated_value REAL DEFAULT 0,
      book_value REAL DEFAULT 0,
      actual_dispatched_quantity REAL DEFAULT 0,
      actual_dispatch_date TEXT,
      lifecycle_status TEXT DEFAULT 'Pending Approval',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inward_gate_passes (
      id TEXT PRIMARY KEY,
      pass_number TEXT UNIQUE NOT NULL,
      inward_date TEXT NOT NULL,
      inward_time TEXT NOT NULL,
      inward_type_id TEXT NOT NULL REFERENCES inward_types(id),
      vendor_id TEXT REFERENCES vendors(id),
      contact_details TEXT,
      challan_number TEXT,
      invoice_number TEXT,
      reference_outward_pass_id TEXT REFERENCES outward_gate_passes(id),
      receiving_department_id TEXT NOT NULL REFERENCES departments(id),
      receiving_location_id TEXT REFERENCES locations(id),
      received_by TEXT NOT NULL REFERENCES profiles(id),
      security_verified_by TEXT REFERENCES profiles(id),
      security_verified_at TEXT,
      vehicle_number TEXT,
      driver_name TEXT,
      remarks TEXT,
      approval_status TEXT NOT NULL DEFAULT 'Verified & Accepted',
      approved_by TEXT REFERENCES profiles(id),
      approved_at TEXT,
      approval_remarks TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inward_gate_pass_items (
      id TEXT PRIMARY KEY,
      inward_pass_id TEXT NOT NULL REFERENCES inward_gate_passes(id) ON DELETE CASCADE,
      outward_item_id TEXT REFERENCES outward_gate_pass_items(id),
      asset_id TEXT REFERENCES assets(id),
      asset_name TEXT NOT NULL,
      serial_number TEXT,
      quantity_received REAL NOT NULL,
      quantity_accepted REAL NOT NULL,
      quantity_rejected REAL NOT NULL DEFAULT 0,
      condition_on_return TEXT,
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_return_transactions (
      id TEXT PRIMARY KEY,
      outward_pass_id TEXT NOT NULL REFERENCES outward_gate_passes(id),
      inward_pass_id TEXT NOT NULL REFERENCES inward_gate_passes(id),
      return_date TEXT NOT NULL,
      recorded_by TEXT NOT NULL REFERENCES profiles(id),
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_return_items (
      id TEXT PRIMARY KEY,
      return_transaction_id TEXT NOT NULL REFERENCES asset_return_transactions(id) ON DELETE CASCADE,
      outward_item_id TEXT NOT NULL REFERENCES outward_gate_pass_items(id),
      quantity_returned REAL NOT NULL,
      quantity_rejected REAL NOT NULL DEFAULT 0,
      condition_status TEXT,
      serial_numbers_reconciled TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS approval_workflows (
      id TEXT PRIMARY KEY,
      workflow_name TEXT NOT NULL,
      department_id TEXT REFERENCES departments(id),
      asset_category_id TEXT REFERENCES asset_categories(id),
      movement_type TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS approval_steps (
      id TEXT PRIMARY KEY,
      workflow_id TEXT NOT NULL REFERENCES approval_workflows(id) ON DELETE CASCADE,
      approval_level INTEGER NOT NULL,
      approver_role_id TEXT NOT NULL REFERENCES roles(id),
      approver_department_id TEXT REFERENCES departments(id),
      sequence_number INTEGER NOT NULL,
      is_mandatory INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS approval_transactions (
      id TEXT PRIMARY KEY,
      module TEXT NOT NULL,
      record_id TEXT NOT NULL,
      step_sequence INTEGER NOT NULL,
      approver_role_name TEXT NOT NULL,
      approver_id TEXT REFERENCES profiles(id),
      decision TEXT NOT NULL,
      remarks TEXT,
      decided_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repair_requests (
      id TEXT PRIMARY KEY,
      repair_number TEXT UNIQUE NOT NULL,
      asset_id TEXT NOT NULL REFERENCES assets(id),
      reported_by TEXT NOT NULL REFERENCES profiles(id),
      vendor_id TEXT REFERENCES vendors(id),
      issue_description TEXT NOT NULL,
      quotation_number TEXT,
      estimated_cost REAL DEFAULT 0,
      actual_cost REAL DEFAULT 0,
      repair_status_id TEXT REFERENCES repair_statuses(id),
      outward_pass_id TEXT REFERENCES outward_gate_passes(id),
      inward_pass_id TEXT REFERENCES inward_gate_passes(id),
      approval_status TEXT NOT NULL DEFAULT 'Pending Approval',
      approved_by TEXT REFERENCES profiles(id),
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS repair_history (
      id TEXT PRIMARY KEY,
      repair_request_id TEXT NOT NULL REFERENCES repair_requests(id) ON DELETE CASCADE,
      status_name TEXT NOT NULL,
      notes TEXT,
      updated_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_transfers (
      id TEXT PRIMARY KEY,
      transfer_number TEXT UNIQUE NOT NULL,
      from_department_id TEXT NOT NULL REFERENCES departments(id),
      to_department_id TEXT NOT NULL REFERENCES departments(id),
      from_location_id TEXT REFERENCES locations(id),
      to_location_id TEXT REFERENCES locations(id),
      transfer_reason_id TEXT NOT NULL REFERENCES transfer_reasons(id),
      requested_by TEXT NOT NULL REFERENCES profiles(id),
      approved_by TEXT REFERENCES profiles(id),
      handed_over_by TEXT REFERENCES profiles(id),
      received_by TEXT REFERENCES profiles(id),
      transfer_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending Approval',
      acknowledged INTEGER NOT NULL DEFAULT 0,
      acknowledged_at TEXT,
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS asset_transfer_items (
      id TEXT PRIMARY KEY,
      transfer_id TEXT NOT NULL REFERENCES asset_transfers(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id),
      remarks TEXT
    );

    CREATE TABLE IF NOT EXISTS asset_verifications (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id),
      verified_by TEXT NOT NULL REFERENCES profiles(id),
      verification_date TEXT NOT NULL,
      location_id TEXT REFERENCES locations(id),
      condition_id TEXT REFERENCES asset_conditions(id),
      status TEXT NOT NULL DEFAULT 'Verified',
      remarks TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient_user_id TEXT REFERENCES profiles(id),
      recipient_role TEXT,
      notification_type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      module TEXT,
      record_id TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT REFERENCES profiles(id),
      username TEXT NOT NULL,
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      record_id TEXT,
      previous_value TEXT,
      new_value TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS master_change_logs (
      id TEXT PRIMARY KEY,
      master_table TEXT NOT NULL,
      record_id TEXT NOT NULL,
      action TEXT NOT NULL,
      changed_by TEXT REFERENCES profiles(id),
      changed_by_username TEXT NOT NULL,
      previous_value TEXT,
      new_value TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS system_settings (
      id TEXT PRIMARY KEY,
      setting_key TEXT UNIQUE NOT NULL,
      setting_value TEXT NOT NULL,
      description TEXT,
      updated_by TEXT REFERENCES profiles(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_profiles_lower_username ON profiles(lower(username));
    CREATE INDEX IF NOT EXISTS idx_profiles_lower_email ON profiles(lower(email));
    CREATE INDEX IF NOT EXISTS idx_profiles_lower_emp_id ON profiles(lower(employee_id));
    CREATE INDEX IF NOT EXISTS idx_profiles_role_id ON profiles(role_id);
    CREATE INDEX IF NOT EXISTS idx_role_permissions_role_granted ON role_permissions(role_id, granted);

    CREATE INDEX IF NOT EXISTS idx_assets_created_at_desc ON assets(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_assets_dept ON assets(current_department_id);
    CREATE INDEX IF NOT EXISTS idx_assets_cat ON assets(category_id);
    CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status_id);
    CREATE INDEX IF NOT EXISTS idx_assets_vendor_id ON assets(vendor_id);
    CREATE INDEX IF NOT EXISTS idx_assets_type_id ON assets(asset_type_id);
    CREATE INDEX IF NOT EXISTS idx_assets_lower_code ON assets(lower(asset_code));
    CREATE INDEX IF NOT EXISTS idx_assets_lower_serial ON assets(lower(serial_number));

    CREATE INDEX IF NOT EXISTS idx_asset_custody_asset_created ON asset_custody(asset_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_asset_custody_is_current ON asset_custody(is_current);
    CREATE INDEX IF NOT EXISTS idx_asset_documents_asset_created ON asset_documents(asset_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_software_licenses_asset_id ON software_licenses(asset_id);

    CREATE INDEX IF NOT EXISTS idx_outward_created_desc ON outward_gate_passes(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_outward_date_desc ON outward_gate_passes(outward_date DESC);
    CREATE INDEX IF NOT EXISTS idx_outward_dept ON outward_gate_passes(requesting_department_id);
    CREATE INDEX IF NOT EXISTS idx_outward_status ON outward_gate_passes(approval_status, return_status);
    CREATE INDEX IF NOT EXISTS idx_outward_vendor_id ON outward_gate_passes(vendor_id);
    CREATE INDEX IF NOT EXISTS idx_outward_items_pass_id ON outward_gate_pass_items(outward_pass_id);
    CREATE INDEX IF NOT EXISTS idx_outward_items_asset_id ON outward_gate_pass_items(asset_id);

    CREATE INDEX IF NOT EXISTS idx_inward_created_desc ON inward_gate_passes(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_inward_date_desc ON inward_gate_passes(inward_date DESC);
    CREATE INDEX IF NOT EXISTS idx_inward_ref ON inward_gate_passes(reference_outward_pass_id);
    CREATE INDEX IF NOT EXISTS idx_inward_dept_id ON inward_gate_passes(receiving_department_id);
    CREATE INDEX IF NOT EXISTS idx_inward_items_pass_id ON inward_gate_pass_items(inward_pass_id);
    CREATE INDEX IF NOT EXISTS idx_inward_items_asset_id ON inward_gate_pass_items(asset_id);

    CREATE INDEX IF NOT EXISTS idx_approval_workflows_type_active ON approval_workflows(movement_type, is_active);
    CREATE INDEX IF NOT EXISTS idx_approval_steps_wf_seq ON approval_steps(workflow_id, sequence_number);
    CREATE INDEX IF NOT EXISTS idx_approval_txns_mod_rec_seq ON approval_transactions(module, record_id, step_sequence);
    CREATE INDEX IF NOT EXISTS idx_approval_txns_decision_decided ON approval_transactions(decision, decided_at DESC);

    CREATE INDEX IF NOT EXISTS idx_repair_requests_created_desc ON repair_requests(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_repair_requests_asset_id ON repair_requests(asset_id);
    CREATE INDEX IF NOT EXISTS idx_repair_history_req_created ON repair_history(repair_request_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_transfers_created_desc ON asset_transfers(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_transfers_date_desc ON asset_transfers(transfer_date DESC);
    CREATE INDEX IF NOT EXISTS idx_transfer_items_transfer_id ON asset_transfer_items(transfer_id);
    CREATE INDEX IF NOT EXISTS idx_transfer_items_asset_id ON asset_transfer_items(asset_id);

    CREATE TABLE IF NOT EXISTS smtp_settings (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL DEFAULT 'smtp',
      host TEXT NOT NULL DEFAULT '',
      port INTEGER NOT NULL DEFAULT 587,
      secure_mode TEXT NOT NULL DEFAULT 'TLS',
      username TEXT NOT NULL DEFAULT '',
      encrypted_password TEXT,
      encryption_iv TEXT,
      encryption_tag TEXT,
      from_email TEXT NOT NULL DEFAULT '',
      from_name TEXT NOT NULL DEFAULT 'HAM-GPMS — Haria L G Rotary Hospital',
      reply_to_email TEXT,
      is_active INTEGER NOT NULL DEFAULT 0,
      last_tested_at TEXT,
      last_test_status TEXT,
      last_test_error TEXT,
      updated_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_notification_rules (
      id TEXT PRIMARY KEY,
      event_key TEXT UNIQUE NOT NULL,
      event_name TEXT NOT NULL,
      event_description TEXT,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      recipient_roles TEXT NOT NULL DEFAULT '[]',
      recipient_emails TEXT DEFAULT '',
      notify_requester INTEGER NOT NULL DEFAULT 1,
      notify_department_hod INTEGER NOT NULL DEFAULT 1,
      notify_biomedical INTEGER NOT NULL DEFAULT 0,
      notify_it INTEGER NOT NULL DEFAULT 0,
      notify_admin INTEGER NOT NULL DEFAULT 0,
      notify_security INTEGER NOT NULL DEFAULT 0,
      notify_accounts INTEGER NOT NULL DEFAULT 0,
      notify_vendor INTEGER NOT NULL DEFAULT 0,
      reminder_days_before INTEGER NOT NULL DEFAULT 2,
      overdue_escalation_days INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_templates (
      id TEXT PRIMARY KEY,
      template_key TEXT UNIQUE NOT NULL,
      event_key TEXT NOT NULL,
      template_name TEXT NOT NULL,
      subject_template TEXT NOT NULL,
      body_html_template TEXT NOT NULL,
      body_text_template TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      updated_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_queue (
      id TEXT PRIMARY KEY,
      dedupe_key TEXT,
      event_key TEXT NOT NULL,
      related_module TEXT,
      related_id TEXT,
      recipient_emails TEXT NOT NULL DEFAULT '[]',
      cc_emails TEXT NOT NULL DEFAULT '[]',
      subject TEXT NOT NULL,
      body_html TEXT NOT NULL,
      body_text TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'Pending',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_retry_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_error TEXT,
      locked_at TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS email_logs (
      id TEXT PRIMARY KEY,
      queue_id TEXT REFERENCES email_queue(id) ON DELETE SET NULL,
      event_key TEXT NOT NULL,
      related_module TEXT,
      related_id TEXT,
      recipient_emails TEXT NOT NULL DEFAULT '[]',
      subject TEXT NOT NULL,
      smtp_host TEXT,
      smtp_port INTEGER,
      status TEXT NOT NULL,
      smtp_message_id TEXT,
      smtp_response TEXT,
      accepted_recipients TEXT NOT NULL DEFAULT '[]',
      rejected_recipients TEXT NOT NULL DEFAULT '[]',
      error_message TEXT,
      attempt_number INTEGER NOT NULL DEFAULT 1,
      triggered_by TEXT REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_created_desc ON notifications(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON notifications(recipient_user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_role_created ON notifications(recipient_role, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_login_history_created_desc ON login_history(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_master_change_logs_created_desc ON master_change_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_desc ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_email_queue_status_retry ON email_queue(status, next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_email_queue_dedupe ON email_queue(dedupe_key);
    CREATE INDEX IF NOT EXISTS idx_email_logs_created_desc ON email_logs(created_at DESC);
  `);

  ensureSqliteEnhancementColumns();
  seedRolesAndPermissions();
  seedHospitalMasters();
  seedReturnableNonReturnableAndEmailDefaults();
}

function ensureSqliteColumn(table: string, col: string, definition: string): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${definition}`);
  }
}

function ensureSqliteEnhancementColumns(): void {
  ensureSqliteColumn('outward_gate_passes', 'has_returnable', 'INTEGER NOT NULL DEFAULT 1');
  ensureSqliteColumn('outward_gate_passes', 'has_non_returnable', 'INTEGER NOT NULL DEFAULT 0');
  ensureSqliteColumn('outward_gate_passes', 'total_returnable_qty', 'REAL NOT NULL DEFAULT 0');
  ensureSqliteColumn('outward_gate_passes', 'total_non_returnable_qty', 'REAL NOT NULL DEFAULT 0');
  ensureSqliteColumn('outward_gate_passes', 'total_expected_return_qty', 'REAL NOT NULL DEFAULT 0');

  ensureSqliteColumn('outward_gate_pass_items', 'movement_classification', "TEXT NOT NULL DEFAULT 'returnable'");
  ensureSqliteColumn('outward_gate_pass_items', 'vendor_id', 'TEXT REFERENCES vendors(id)');
  ensureSqliteColumn('outward_gate_pass_items', 'destination_name', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'purpose_id', 'TEXT REFERENCES outward_purposes(id)');
  ensureSqliteColumn('outward_gate_pass_items', 'purpose_name', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'expected_return_date', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'expected_return_quantity', 'REAL NOT NULL DEFAULT 0');
  ensureSqliteColumn('outward_gate_pass_items', 'expected_return_remarks', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'non_returnable_purpose', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'non_returnable_reason', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'unit', "TEXT DEFAULT 'Nos'");
  ensureSqliteColumn('outward_gate_pass_items', 'estimated_value', 'REAL DEFAULT 0');
  ensureSqliteColumn('outward_gate_pass_items', 'book_value', 'REAL DEFAULT 0');
  ensureSqliteColumn('outward_gate_pass_items', 'actual_dispatched_quantity', 'REAL DEFAULT 0');
  ensureSqliteColumn('outward_gate_pass_items', 'actual_dispatch_date', 'TEXT');
  ensureSqliteColumn('outward_gate_pass_items', 'lifecycle_status', "TEXT DEFAULT 'Pending Approval'");

  ensureSqliteColumn('inward_gate_passes', 'approved_by', 'TEXT REFERENCES profiles(id)');
  ensureSqliteColumn('inward_gate_passes', 'approved_at', 'TEXT');
  ensureSqliteColumn('inward_gate_passes', 'approval_remarks', 'TEXT');

  ensureSqliteColumn('asset_documents', 'related_module', 'TEXT');
  ensureSqliteColumn('asset_documents', 'related_id', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_outward_items_classification ON outward_gate_pass_items(movement_classification, outward_pass_id);
    CREATE INDEX IF NOT EXISTS idx_asset_documents_related ON asset_documents(related_module, related_id);
  `);
}

function seedReturnableNonReturnableAndEmailDefaults(): void {
  const insStatus = db.prepare(
    'INSERT OR IGNORE INTO asset_statuses (id, code, name, description) VALUES (?, ?, ?, ?)'
  );
  for (const [c, n, d] of [
    ['PND_DISP', 'Pending Disposal Approval', 'Awaiting administrative/management approval for permanent disposal or movement'],
    ['APP_DISP', 'Approved for Disposal', 'Approved for permanent disposal, sale, donation, or write-off; awaiting gate dispatch'],
    ['PERM_DISP', 'Permanently Dispatched', 'Physically dispatched outside hospital on a Non-Returnable gate pass'],
    ['DONATED', 'Donated', 'Permanently donated to an external institution with audit trail preserved'],
    ['SOLD', 'Sold', 'Permanently sold / auctioned with audit trail preserved'],
    ['WRITEOFF', 'Written Off', 'Written off from active clinical service with historical record preserved'],
  ]) {
    insStatus.run(crypto.randomUUID(), c, n, d);
  }

  const insPurp = db.prepare(
    'INSERT OR IGNORE INTO outward_purposes (id, code, name, requires_return, description) VALUES (?, ?, ?, ?, ?)'
  );
  for (const [c, n, req, d] of [
    ['CONSUMABLE', 'Consumable Supply', 0, 'Non-returnable consumable or cartridge supply/replacement'],
    ['PERM_TRF', 'Permanent Transfer', 0, 'Permanent external inter-hospital or partner transfer'],
    ['DONATION', 'Donation', 0, 'Charitable donation of hospital equipment or consumables'],
    ['SALE', 'Sale', 0, 'Sale or buyback of old equipment/scrap'],
    ['SCRAP', 'Scrap', 0, 'Permanent scrap movement after condemnation'],
    ['DISPOSAL', 'Disposal', 0, 'Bio-medical or e-waste permanent disposal'],
    ['WRITEOFF', 'Write-off', 0, 'Asset write-off and permanent removal'],
    ['REPL_EXCH', 'Replacement Exchange', 0, 'Non-returnable old unit surrendered in vendor exchange'],
    ['PERM_EXT', 'Permanent External Movement', 0, 'Other permanent non-returnable movement'],
  ]) {
    insPurp.run(crypto.randomUUID(), c, n, req, d);
  }

  db.exec(`
    UPDATE outward_gate_pass_items
    SET expected_return_quantity = quantity_outward
    WHERE COALESCE(movement_classification, 'returnable') = 'returnable' AND COALESCE(expected_return_quantity, 0) = 0;

    UPDATE outward_gate_passes
    SET total_returnable_qty = COALESCE((
          SELECT SUM(CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'returnable' THEN oi.quantity_outward ELSE 0 END)
          FROM outward_gate_pass_items oi WHERE oi.outward_pass_id = outward_gate_passes.id
        ), 0),
        total_expected_return_qty = COALESCE((
          SELECT SUM(CASE WHEN COALESCE(oi.movement_classification, 'returnable') = 'returnable' THEN oi.quantity_outward ELSE 0 END)
          FROM outward_gate_pass_items oi WHERE oi.outward_pass_id = outward_gate_passes.id
        ), 0)
    WHERE total_returnable_qty = 0 AND total_non_returnable_qty = 0;
  `);

  const insRule = db.prepare(`
    INSERT OR IGNORE INTO email_notification_rules (
      id, event_key, event_name, event_description, is_enabled, recipient_roles, recipient_emails,
      notify_requester, notify_department_hod, notify_biomedical, notify_it, notify_admin,
      notify_security, notify_accounts, notify_vendor, reminder_days_before, overdue_escalation_days
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of DEFAULT_EMAIL_RULES) {
    insRule.run(
      crypto.randomUUID(),
      r.event_key,
      r.event_name,
      r.event_description,
      r.is_enabled ? 1 : 0,
      JSON.stringify(r.recipient_roles),
      r.recipient_emails,
      r.notify_requester ? 1 : 0,
      r.notify_department_hod ? 1 : 0,
      r.notify_biomedical ? 1 : 0,
      r.notify_it ? 1 : 0,
      r.notify_admin ? 1 : 0,
      r.notify_security ? 1 : 0,
      r.notify_accounts ? 1 : 0,
      r.notify_vendor ? 1 : 0,
      r.reminder_days_before,
      r.overdue_escalation_days
    );
  }

  const insTpl = db.prepare(`
    INSERT OR IGNORE INTO email_templates (
      id, template_key, event_key, template_name, subject_template, body_html_template, body_text_template, is_active
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  for (const t of DEFAULT_EMAIL_TEMPLATES) {
    insTpl.run(
      crypto.randomUUID(),
      t.template_key,
      t.event_key,
      t.template_name,
      t.subject_template,
      t.body_html_template,
      t.body_text_template
    );
  }
}

function seedRolesAndPermissions(): void {
  const roleCount = db.prepare('SELECT COUNT(*) as cnt FROM roles').get() as { cnt: number };
  if (roleCount.cnt > 0) return;

  const roles = [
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
  ];

  const insertRole = db.prepare('INSERT INTO roles (id, code, name, description, is_system) VALUES (?, ?, ?, ?, 1)');
  const roleIds: Record<string, string> = {};
  for (const [code, name, description] of roles) {
    const id = crypto.randomUUID();
    roleIds[code] = id;
    insertRole.run(id, code, name, description);
  }

  const modules = [
    'dashboard', 'assets', 'inward', 'outward', 'returns', 'repairs',
    'transfers', 'approvals', 'security_gate', 'vendors', 'masters',
    'users', 'reports', 'audit_trail', 'settings',
  ];
  const actions = [
    'view', 'create', 'edit', 'delete', 'submit', 'approve',
    'reject', 'verify', 'cancel', 'export', 'print', 'configure',
  ];

  const insertPerm = db.prepare('INSERT INTO permissions (id, module, action, description) VALUES (?, ?, ?, ?)');
  const permIds: Record<string, string> = {};
  for (const mod of modules) {
    for (const act of actions) {
      const id = crypto.randomUUID();
      permIds[`${mod}:${act}`] = id;
      insertPerm.run(id, mod, act, `${act} in ${mod}`);
    }
  }

  const insertRP = db.prepare('INSERT INTO role_permissions (id, role_id, permission_id, granted) VALUES (?, ?, ?, 1)');
  const grant = (roleCode: string, mod: string, acts: string[]) => {
    const rId = roleIds[roleCode];
    if (!rId) return;
    for (const act of acts) {
      const pId = permIds[`${mod}:${act}`];
      if (pId) insertRP.run(crypto.randomUUID(), rId, pId);
    }
  };

  // Super Admin gets everything
  for (const mod of modules) {
    grant('SUPER_ADMIN', mod, actions);
  }

  // Hospital Administrator
  for (const mod of modules.filter((m) => m !== 'users' && m !== 'settings')) {
    grant('HOSP_ADMIN', mod, ['view', 'create', 'edit', 'submit', 'approve', 'reject', 'cancel', 'export', 'print', 'verify']);
  }
  grant('HOSP_ADMIN', 'users', ['view']);
  grant('HOSP_ADMIN', 'settings', ['view']);

  // Technical & Operational Departments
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

  // Accounts Department
  grant('ACCOUNTS_DEPT', 'dashboard', ['view']);
  grant('ACCOUNTS_DEPT', 'assets', ['view', 'export', 'print']);
  grant('ACCOUNTS_DEPT', 'inward', ['view', 'export', 'print']);
  grant('ACCOUNTS_DEPT', 'outward', ['view', 'export', 'print']);
  grant('ACCOUNTS_DEPT', 'repairs', ['view', 'approve', 'export', 'print']);
  grant('ACCOUNTS_DEPT', 'vendors', ['view', 'export']);
  grant('ACCOUNTS_DEPT', 'reports', ['view', 'export', 'print']);

  // Department HOD
  grant('DEPT_HOD', 'dashboard', ['view']);
  grant('DEPT_HOD', 'assets', ['view', 'print']);
  grant('DEPT_HOD', 'inward', ['view', 'create', 'submit', 'print']);
  grant('DEPT_HOD', 'outward', ['view', 'create', 'submit', 'approve', 'reject', 'print']);
  grant('DEPT_HOD', 'returns', ['view', 'print']);
  grant('DEPT_HOD', 'repairs', ['view', 'create', 'approve', 'reject']);
  grant('DEPT_HOD', 'transfers', ['view', 'create', 'approve', 'reject']);
  grant('DEPT_HOD', 'approvals', ['view', 'approve', 'reject']);
  grant('DEPT_HOD', 'reports', ['view', 'export', 'print']);

  // Department User
  grant('DEPT_USER', 'dashboard', ['view']);
  grant('DEPT_USER', 'assets', ['view', 'print']);
  grant('DEPT_USER', 'inward', ['view', 'create', 'submit', 'print']);
  grant('DEPT_USER', 'outward', ['view', 'create', 'submit', 'print']);
  grant('DEPT_USER', 'returns', ['view']);
  grant('DEPT_USER', 'repairs', ['view', 'create', 'submit']);
  grant('DEPT_USER', 'transfers', ['view', 'create', 'submit']);

  // Security Supervisor & Security Gate Operator (verify physical movement, CANNOT edit quantities)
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

  // Management / Auditor (Strict read-only)
  for (const mod of ['dashboard', 'assets', 'inward', 'outward', 'returns', 'repairs', 'transfers', 'vendors', 'reports', 'audit_trail']) {
    grant('MGMT_AUDITOR', mod, ['view', 'export', 'print']);
  }
}

function seedHospitalMasters(): void {
  const deptCount = db.prepare('SELECT COUNT(*) as cnt FROM departments').get() as { cnt: number };
  if (deptCount.cnt > 0) return;

  const insertSettings = db.prepare(
    'INSERT OR IGNORE INTO system_settings (id, setting_key, setting_value, description) VALUES (?, ?, ?, ?)'
  );
  const defaultSettings = [
    ['hospital_name', 'Haria L G Rotary Hospital', 'Official institution name'],
    ['hospital_address', 'GIDC Industrial Area, Vapi, Gujarat 396195', 'Hospital campus address'],
    ['hospital_contact', '+91 260 240 1100 | biomedical@rotaryhospital.org', 'Hospital administrative contact'],
    ['app_name', 'HAM-GPMS', 'Application short name'],
    ['financial_year', '2026-27', 'Active financial year for pass numbering'],
    ['date_format', 'DD-MM-YYYY', 'Default date display format'],
    ['timezone', 'Asia/Kolkata', 'Operational timezone'],
    ['currency_symbol', '₹', 'Currency symbol'],
    ['asset_code_prefix', 'HLGRH-AST', 'Prefix for registered asset codes'],
    ['outward_prefix', 'OUT', 'Prefix for outward gate passes'],
    ['inward_prefix', 'IN', 'Prefix for inward gate passes'],
    ['transfer_prefix', 'TRF', 'Prefix for asset transfers'],
    ['repair_prefix', 'REP', 'Prefix for repair requests'],
  ];
  for (const [k, v, d] of defaultSettings) {
    insertSettings.run(crypto.randomUUID(), k, v, d);
  }

  const insertPrefix = db.prepare(
    'INSERT OR IGNORE INTO gate_pass_prefixes (id, module, prefix, next_sequence) VALUES (?, ?, ?, 1)'
  );
  for (const [m, p] of [['OUTWARD', 'OUT'], ['INWARD', 'IN'], ['TRANSFER', 'TRF'], ['REPAIR', 'REP']]) {
    insertPrefix.run(crypto.randomUUID(), m, p);
  }

  // Departments
  const deptStmt = db.prepare(
    'INSERT INTO departments (id, code, name, head_name, description, location, contact_number, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const deptIds: Record<string, string> = {};
  const depts = [
    ['IT', 'IT', 'Rajesh Mehta', 'IT Infrastructure, HIS & Networking', 'Admin Block - 2nd Floor', '0260-2401101', 'it@rotaryhospital.org'],
    ['BIO', 'Biomedical', 'Dr. Sneha Kulkarni', 'Biomedical Engineering & Life Support', 'Biomedical Wing - Ground Floor', '0260-2401102', 'biomedical@rotaryhospital.org'],
    ['MNT', 'Maintenance', 'Suresh Patel', 'Electrical, HVAC & Facility Maintenance', 'Utility Annex', '0260-2401103', 'maintenance@rotaryhospital.org'],
    ['ADM', 'Administration', 'Anil Deshmukh', 'Hospital Administration & Security', 'Main Block - 1st Floor', '0260-2401104', 'admin@rotaryhospital.org'],
    ['LAB', 'Laboratory', 'Dr. Kavita Shah', 'Pathology, Microbiology & Biochemistry', 'Diagnostic Wing - 1st Floor', '0260-2401105', 'lab@rotaryhospital.org'],
    ['RAD', 'Radiology', 'Dr. Vikram Joshi', 'CT, MRI, X-Ray & Ultrasound', 'Imaging Center - Ground Floor', '0260-2401106', 'radiology@rotaryhospital.org'],
    ['PHM', 'Pharmacy', 'Manish Desai', 'In-Patient & Out-Patient Pharmacy', 'Main Lobby - Ground Floor', '0260-2401107', 'pharmacy@rotaryhospital.org'],
    ['NUR', 'Nursing', 'Matron Sunita Nair', 'ICU, NICU, OT & Inpatient Wards', 'Clinical Block - 3rd Floor', '0260-2401108', 'nursing@rotaryhospital.org'],
  ];
  for (const [code, name, head, desc, loc, phone, email] of depts) {
    const id = crypto.randomUUID();
    deptIds[code] = id;
    deptStmt.run(id, code, name, head, desc, loc, phone, email);
  }

  // Designations
  const desigStmt = db.prepare('INSERT INTO designations (id, code, name, description) VALUES (?, ?, ?, ?)');
  const desigIds: Record<string, string> = {};
  for (const [code, name, desc] of [
    ['HOD', 'Head of Department', 'Departmental Head & Primary Approver'],
    ['BME', 'Biomedical Engineer', 'Medical Equipment Calibration & Maintenance'],
    ['SYS_ENG', 'IT Systems Engineer', 'Servers, Workstations & Hospital Network'],
    ['MNT_SUP', 'Maintenance Supervisor', 'Facility & Electrical Operations'],
    ['SEC_CHF', 'Chief Security Officer', 'Gate Control & Physical Movement Audit'],
    ['NS_SUP', 'Nursing Superintendent', 'Ward & ICU Equipment Custodian'],
    ['MED_SUP', 'Medical Superintendent', 'Senior Hospital Administrator'],
    ['PUR_MGR', 'Purchase Officer', 'Procurement & Vendor Management'],
  ]) {
    const id = crypto.randomUUID();
    desigIds[code] = id;
    desigStmt.run(id, code, name, desc);
  }

  // Employee Statuses
  const empStatStmt = db.prepare('INSERT INTO employee_statuses (id, code, name, description) VALUES (?, ?, ?, ?)');
  for (const [c, n, d] of [
    ['ACTIVE', 'Active', 'Currently employed'],
    ['ON_LEAVE', 'On Leave', 'Extended leave'],
    ['RESIGNED', 'Resigned', 'Separated from hospital'],
  ]) {
    empStatStmt.run(crypto.randomUUID(), c, n, d);
  }

  // Employees
  const empStmt = db.prepare(
    'INSERT INTO employees (id, employee_id, name, department_id, designation_id, mobile_number, email, joining_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const empIds: Record<string, string> = {};
  for (const [eid, name, dCode, desCode, mob, email, jDate] of [
    ['HLGRH-101', 'Rajesh Mehta', 'IT', 'HOD', '9825011101', 'rajesh.mehta@rotaryhospital.org', '2021-04-12'],
    ['HLGRH-102', 'Dr. Sneha Kulkarni', 'BIO', 'BME', '9825011102', 'sneha.kulkarni@rotaryhospital.org', '2020-08-01'],
    ['HLGRH-103', 'Suresh Patel', 'MNT', 'MNT_SUP', '9825011103', 'suresh.patel@rotaryhospital.org', '2019-02-18'],
    ['HLGRH-104', 'Anil Deshmukh', 'ADM', 'MED_SUP', '9825011104', 'anil.deshmukh@rotaryhospital.org', '2018-06-10'],
    ['HLGRH-105', 'Dr. Kavita Shah', 'LAB', 'HOD', '9825011105', 'kavita.shah@rotaryhospital.org', '2020-11-15'],
    ['HLGRH-106', 'Dr. Vikram Joshi', 'RAD', 'HOD', '9825011106', 'vikram.joshi@rotaryhospital.org', '2019-09-20'],
    ['HLGRH-107', 'Matron Sunita Nair', 'NUR', 'NS_SUP', '9825011107', 'sunita.nair@rotaryhospital.org', '2017-03-05'],
    ['HLGRH-108', 'Mahesh Solanki', 'ADM', 'SEC_CHF', '9825011108', 'mahesh.solanki@rotaryhospital.org', '2022-01-10'],
  ]) {
    const id = crypto.randomUUID();
    empIds[eid] = id;
    empStmt.run(id, eid, name, deptIds[dCode], desigIds[desCode], mob, email, jDate, 'Active');
  }

  // Buildings, Floors, Rooms, Locations
  const bStmt = db.prepare('INSERT INTO buildings (id, code, name, description) VALUES (?, ?, ?, ?)');
  const bMain = crypto.randomUUID();
  const bDiag = crypto.randomUUID();
  const bUtil = crypto.randomUUID();
  bStmt.run(bMain, 'BLD-MAIN', 'Main Hospital Block', 'IPD, ICU, OT & Administration');
  bStmt.run(bDiag, 'BLD-DIAG', 'Diagnostic & Imaging Wing', 'Radiology, Pathology & Biomedical');
  bStmt.run(bUtil, 'BLD-UTIL', 'Utility & Engineering Annex', 'HVAC, DG Sets & Maintenance Workshop');

  const fStmt = db.prepare('INSERT INTO floors (id, code, name, building_id, description) VALUES (?, ?, ?, ?, ?)');
  const fGrd = crypto.randomUUID();
  const f1st = crypto.randomUUID();
  const f2nd = crypto.randomUUID();
  const f3rd = crypto.randomUUID();
  fStmt.run(fGrd, 'FL-00', 'Ground Floor', bMain, 'Emergency, OPD & Radiology');
  fStmt.run(f1st, 'FL-01', 'First Floor', bMain, 'Administration, Pharmacy & Pathology');
  fStmt.run(f2nd, 'FL-02', 'Second Floor', bMain, 'IT Server Room & Modular OT Complex');
  fStmt.run(f3rd, 'FL-03', 'Third Floor', bMain, 'ICU, NICU & General Wards');

  const rStmt = db.prepare('INSERT INTO rooms (id, code, name, floor_id, description) VALUES (?, ?, ?, ?, ?)');
  rStmt.run(crypto.randomUUID(), 'RM-ICU1', 'ICU Bay 1', f3rd, '16-bed Critical Care Unit');
  rStmt.run(crypto.randomUUID(), 'RM-SRV', 'Central Server Room', f2nd, 'Data Center & Core Switches');
  rStmt.run(crypto.randomUUID(), 'RM-RAD', 'CT & MRI Suite', fGrd, 'Shielded Diagnostic Imaging Bay');

  const locStmt = db.prepare(
    'INSERT INTO locations (id, code, name, building_id, floor_id, department_id, room_number, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const locIds: Record<string, string> = {};
  for (const [code, name, bId, fId, dCode, room, desc] of [
    ['LOC-ICU', 'ICU Critical Care Bay', bMain, f3rd, 'NUR', '301', 'Ventilators & Patient Monitors'],
    ['LOC-SRV', 'Central IT Data Center', bMain, f2nd, 'IT', '204', 'HIS Servers, Firewall & Core Rack'],
    ['LOC-BIO', 'Biomedical Calibration Lab', bDiag, fGrd, 'BIO', 'G-12', 'Biomedical Testing & Spares'],
    ['LOC-LAB', 'Central Pathology Lab', bDiag, f1st, 'LAB', '108', 'Analyzers & Centrifuges'],
    ['LOC-RAD', 'Radiology Imaging Suite', bDiag, fGrd, 'RAD', 'G-04', 'CT Scanner, Digital X-Ray & USG'],
    ['LOC-PHM', 'Main Inpatient Pharmacy', bMain, fGrd, 'PHM', 'G-02', 'Cold Chain & Billing Terminals'],
    ['LOC-MNT', 'Engineering & HVAC Bay', bUtil, fGrd, 'MNT', 'U-01', 'Chillers, UPS & Electrical Panels'],
    ['LOC-ADM', 'Admin & Security Control', bMain, f1st, 'ADM', '101', 'Main Gate & Admin Office'],
  ]) {
    const id = crypto.randomUUID();
    locIds[code] = id;
    locStmt.run(id, code, name, bId, fId, deptIds[dCode], room, desc);
  }

  // Vendor Categories & Vendors
  const vcStmt = db.prepare('INSERT INTO vendor_categories (id, code, name, description) VALUES (?, ?, ?, ?)');
  const vcMed = crypto.randomUUID();
  const vcIt = crypto.randomUUID();
  const vcFac = crypto.randomUUID();
  vcStmt.run(vcMed, 'VC-MED', 'Medical & Biomedical OEM', 'OEMs & Authorized Biomedical Service Partners');
  vcStmt.run(vcIt, 'VC-IT', 'IT & Networking Partner', 'Hardware, Server & Software License Vendors');
  vcStmt.run(vcFac, 'VC-FAC', 'Facility & Calibration', 'HVAC, Electrical & NABL Calibration Labs');

  const vStmt = db.prepare(
    'INSERT INTO vendors (id, code, name, vendor_type, contact_person, mobile_number, email, address, gst_number, pan_number, city, state, pincode, vendor_category_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  );
  const vIds: Record<string, string> = {};
  for (const [code, name, vType, cp, mob, email, addr, gst, pan, city, state, pin, vcId] of [
    ['VND-001', 'MedTech Precision Services Pvt. Ltd.', 'OEM Service & Calibration', 'Rohan Kulkarni', '9820144501', 'service@medtechprecision.in', 'Plot 42, MIDC Andheri East', '27AABCM1234F1Z5', 'AABCM1234F', 'Mumbai', 'Maharashtra', '400093', vcMed],
    ['VND-002', 'Philips Healthcare India Authorized Partner', 'Biomedical OEM', 'Deepak Nair', '9820144502', 'support@philipspartner.in', '304 Solitaire Corporate Park', '24AAACP4567G1Z2', 'AAACP4567G', 'Ahmedabad', 'Gujarat', '380015', vcMed],
    ['VND-003', 'Apex IT Solutions & Systems', 'IT Hardware & AMC', 'Karan Shah', '9820144503', 'desk@apexitsystems.in', '12 Technopolis Plaza, Ring Road', '24AABCA8910H1Z9', 'AABCA8910H', 'Surat', 'Gujarat', '395002', vcIt],
    ['VND-004', 'VoltCare Engineering & HVAC Services', 'Facility & Electrical', 'Prakash Patel', '9820144504', 'ops@voltcare.in', 'GIDC Phase II, Vapi', '24AABCV5511K1Z1', 'AABCV5511K', 'Vapi', 'Gujarat', '396195', vcFac],
  ]) {
    const id = crypto.randomUUID();
    vIds[code] = id;
    vStmt.run(id, code, name, vType, cp, mob, email, addr, gst, pan, city, state, pin, vcId);
  }

  // Asset Types
  const atStmt = db.prepare('INSERT INTO asset_types (id, code, name, description) VALUES (?, ?, ?, ?)');
  const atFixed = crypto.randomUUID();
  const atTangible = crypto.randomUUID();
  const atIntangible = crypto.randomUUID();
  atStmt.run(atFixed, 'FIXED', 'Fixed Asset', 'Capital medical, IT, electrical, and infrastructure equipment');
  atStmt.run(atTangible, 'TANGIBLE', 'Tangible Asset', 'Portable devices, instruments, tools, and movable items');
  atStmt.run(atIntangible, 'INTANGIBLE', 'Intangible Asset', 'Software licenses, HIS modules, and digital IP');

  // Asset Categories
  const acStmt = db.prepare(
    'INSERT INTO asset_categories (id, code, name, asset_type_id, description) VALUES (?, ?, ?, ?, ?)'
  );
  const acIds: Record<string, string> = {};
  for (const [code, name, typeId, desc] of [
    ['MED', 'Medical Equipment', atFixed, 'Clinical patient care & critical care equipment'],
    ['BIO', 'Biomedical Equipment', atFixed, 'Infusion pumps, monitors, ventilators & defibrillators'],
    ['IT', 'IT Equipment', atFixed, 'Workstations, printers & hospital terminals'],
    ['SRV', 'Computers and Servers', atFixed, 'Rack servers, storage arrays & HIS nodes'],
    ['NET', 'Networking Equipment', atFixed, 'Core switches, firewalls & access points'],
    ['LAB', 'Laboratory Equipment', atFixed, 'Analyzers, centrifuges & biosafety cabinets'],
    ['RAD', 'Radiology Equipment', atFixed, 'CT, MRI, X-Ray & ultrasound machines'],
    ['ELC', 'Electrical Equipment', atFixed, 'UPS, DG sets & voltage stabilizers'],
    ['FRN', 'Furniture', atFixed, 'ICU beds, OT tables & medical cabinets'],
    ['PRT', 'Portable Devices', atTangible, 'Handheld pulse oximeters, glucometers & tablets'],
    ['SWL', 'Software Licenses', atIntangible, 'HIS, PACS, OS & cybersecurity subscriptions'],
  ]) {
    const id = crypto.randomUUID();
    acIds[code] = id;
    acStmt.run(id, code, name, typeId, desc);
  }

  // Asset Subcategories
  const subStmt = db.prepare(
    'INSERT INTO asset_subcategories (id, code, name, parent_category_id, description) VALUES (?, ?, ?, ?, ?)'
  );
  const subIds: Record<string, string> = {};
  for (const [code, name, catCode, desc] of [
    ['SUB-MON', 'Multiparameter Patient Monitors', 'BIO', 'ICU bedside telemetry & SpO2 monitors'],
    ['SUB-VNT', 'ICU Ventilators', 'MED', 'Invasive and non-invasive life support ventilators'],
    ['SUB-INF', 'Syringe & Infusion Pumps', 'BIO', 'Precision IV drug delivery pumps'],
    ['SUB-SRV', 'Enterprise Rack Servers', 'SRV', 'HIS & PACS compute servers'],
    ['SUB-WS', 'Clinical Workstations', 'IT', 'Nursing station & billing desktops'],
    ['SUB-ANL', 'Biochemistry Analyzers', 'LAB', 'Automated lab analyzers'],
    ['SUB-IMG', 'Digital Imaging Systems', 'RAD', 'CT, X-Ray & USG consoles'],
    ['SUB-UPS', 'Online Medical UPS', 'ELC', 'Critical power backup units'],
    ['SUB-HIS', 'Hospital Information System (HIS)', 'SWL', 'Core clinical & billing software licenses'],
  ]) {
    const id = crypto.randomUUID();
    subIds[code] = id;
    subStmt.run(id, code, name, acIds[catCode], desc);
  }

  // Conditions, Statuses, Inward Types, Outward Purposes, Repair Statuses, Transfer Reasons
  const condStmt = db.prepare('INSERT INTO asset_conditions (id, code, name, description) VALUES (?, ?, ?, ?)');
  for (const [c, n, d] of [
    ['NEW', 'New', 'Brand new factory sealed'],
    ['EXC', 'Excellent', 'Optimal calibrated performance'],
    ['GOOD', 'Good', 'Standard working order'],
    ['AVG', 'Average', 'Functional with minor wear'],
    ['DMG', 'Damaged', 'Physically damaged'],
    ['NFN', 'Non-Functional', 'Requires troubleshooting'],
    ['UREP', 'Under Repair', 'Currently undergoing repair'],
  ]) {
    condStmt.run(crypto.randomUUID(), c, n, d);
  }

  const statStmt = db.prepare('INSERT INTO asset_statuses (id, code, name, description) VALUES (?, ?, ?, ?)');
  for (const [c, n, d] of [
    ['ACT', 'Active', 'In active hospital service'],
    ['UREP', 'Under Repair', 'Sent or queued for repair'],
    ['OUT', 'Outside Hospital', 'Dispatched outside campus via outward gate pass'],
    ['DMG', 'Damaged', 'Damaged and quarantined'],
    ['SCR', 'Scrapped', 'Decommissioned scrap'],
    ['DSP', 'Disposed', 'Disposed per biomedical norms'],
    ['LOST', 'Lost', 'Missing / under investigation'],
    ['TRF', 'Transferred', 'Transferred between departments'],
    ['INACT', 'Inactive', 'Standby or retired'],
  ]) {
    statStmt.run(crypto.randomUUID(), c, n, d);
  }

  const inTypeStmt = db.prepare('INSERT INTO inward_types (id, code, name, description) VALUES (?, ?, ?, ?)');
  for (const [c, n, d] of [
    ['NEW_PUR', 'New Purchase', 'Direct procurement against PO/Invoice'],
    ['VND_DEL', 'Vendor Delivery', 'Vendor consignment delivery'],
    ['REP_RET', 'Repaired Asset Received', 'Return of repaired asset against Outward Pass'],
    ['AMC_RET', 'AMC Equipment Received', 'Return after AMC preventive maintenance'],
    ['CAL_RET', 'Calibration Equipment Received', 'Return after NABL calibration'],
    ['WAR_REP', 'Warranty Replacement', 'OEM warranty replacement receipt'],
    ['DEMO', 'Equipment Demonstration', 'Vendor demo equipment entry'],
    ['TMP_RET', 'Temporary Return', 'Return from temporary loan'],
    ['OTHER', 'Other', 'Miscellaneous inward receipt'],
  ]) {
    inTypeStmt.run(crypto.randomUUID(), c, n, d);
  }

  const outPurpStmt = db.prepare(
    'INSERT INTO outward_purposes (id, code, name, requires_return, description) VALUES (?, ?, ?, ?, ?)'
  );
  for (const [c, n, req, d] of [
    ['REPAIR', 'Repair', 1, 'External repair at vendor facility'],
    ['AMC', 'AMC Service', 1, 'Scheduled AMC servicing'],
    ['CAL', 'Calibration', 1, 'NABL / OEM calibration'],
    ['WARRANTY', 'Warranty Claim', 1, 'OEM warranty service or replacement'],
    ['REPLACE', 'Replacement', 1, 'Hardware swap or replacement'],
    ['INSPECT', 'Vendor Inspection', 1, 'Technical inspection outside premises'],
    ['DEMO', 'Demonstration', 1, 'Return of demonstration unit'],
    ['LOAN', 'Temporary Loan', 1, 'Temporary inter-unit loan'],
    ['EXT_TEST', 'External Testing', 1, 'Lab or regulatory testing'],
    ['OTHER', 'Other', 0, 'Other authorized outward movement'],
  ]) {
    outPurpStmt.run(crypto.randomUUID(), c, n, req, d);
  }

  const repStatStmt = db.prepare('INSERT INTO repair_statuses (id, code, name, description) VALUES (?, ?, ?, ?)');
  for (const [c, n, d] of [
    ['LOGGED', 'Logged', 'Repair ticket created'],
    ['QUOTED', 'Quotation Received', 'Vendor cost quotation under review'],
    ['APPROVED', 'Approved for Repair', 'Approved for external or internal repair'],
    ['IN_PROG', 'In Progress', 'Undergoing repair'],
    ['DISPATCHED', 'Sent to Vendor', 'Dispatched via Outward Gate Pass'],
    ['COMPLETED', 'Completed', 'Repaired, tested and returned'],
    ['CLOSED', 'Closed', 'Verified and closed'],
  ]) {
    repStatStmt.run(crypto.randomUUID(), c, n, d);
  }

  const trfStmt = db.prepare('INSERT INTO transfer_reasons (id, code, name, description) VALUES (?, ?, ?, ?)');
  for (const [c, n, d] of [
    ['EXP', 'Department Expansion', 'New ward or ICU bed expansion'],
    ['REALLOC', 'Resource Reallocation', 'Balancing equipment utilization'],
    ['UPGRADE', 'Department Upgrade', 'Replacement with newer model'],
    ['TEMP', 'Temporary Clinical Need', 'Short-term clinical support'],
  ]) {
    trfStmt.run(crypto.randomUUID(), c, n, d);
  }

  // Additional Configurable Masters (§5.14)
  const simpleInsert = (table: string, rows: Array<[string, string]>) => {
    const stmt = db.prepare(`INSERT INTO ${table} (id, code, name) VALUES (?, ?, ?)`);
    for (const [c, n] of rows) stmt.run(crypto.randomUUID(), c, n);
  };

  simpleInsert('rejection_reasons', [
    ['DMG_TRANSIT', 'Damaged in Transit'],
    ['WRONG_SPEC', 'Wrong Specification / Model'],
    ['UNAUTH', 'Unapproved Outward Request'],
    ['QTY_MISMATCH', 'Quantity Mismatch at Gate'],
  ]);
  simpleInsert('cancellation_reasons', [
    ['DUP', 'Duplicate Entry'],
    ['NO_LONGER', 'Requirement Cancelled'],
    ['VENDOR_CHG', 'Vendor Changed'],
  ]);
  simpleInsert('document_types', [
    ['INV', 'Tax Invoice'],
    ['CHLN', 'Delivery Challan'],
    ['QUOT', 'Vendor Quotation'],
    ['CAL_CERT', 'Calibration Certificate'],
    ['WAR_CARD', 'Warranty Card'],
  ]);
  simpleInsert('transport_types', [
    ['COURIER', 'Courier / Logistics'],
    ['VND_VAN', 'Vendor Service Van'],
    ['HOSP_VEH', 'Hospital Vehicle'],
    ['HAND', 'Hand Carry by Authorized Engineer'],
  ]);
  simpleInsert('measurement_units', [
    ['NOS', 'Nos'],
    ['SET', 'Set'],
    ['UNIT', 'Unit'],
    ['LIC', 'License'],
    ['BOX', 'Box'],
  ]);
  simpleInsert('notification_types', [
    ['APPROVAL', 'Approval Alert'],
    ['OVERDUE', 'Overdue Return Alert'],
    ['PARTIAL', 'Partial Return Alert'],
    ['EXPIRY', 'AMC / Warranty Expiry'],
  ]);
  simpleInsert('approval_statuses', [
    ['PENDING', 'Pending Approval'],
    ['IN_REVIEW', 'In Review'],
    ['APPROVED', 'Approved'],
    ['REJECTED', 'Rejected'],
    ['SENT_BACK', 'Sent Back'],
  ]);

  db.prepare(
    'INSERT INTO financial_years (id, code, name, start_date, end_date, is_current) VALUES (?, ?, ?, ?, ?, 1)'
  ).run(crypto.randomUUID(), 'FY26-27', '2026-27', '2026-04-01', '2027-03-31');

  // Default Approval Workflows (§10)
  const roleRows = db.prepare('SELECT id, code FROM roles').all() as Array<{ id: string; code: string }>;
  const roleByCode: Record<string, string> = {};
  for (const r of roleRows) roleByCode[r.code] = r.id;

  const wfOutId = crypto.randomUUID();
  db.prepare('INSERT INTO approval_workflows (id, workflow_name, movement_type) VALUES (?, ?, ?)').run(
    wfOutId,
    'Standard Hospital Outward Gate Pass Workflow',
    'Outward'
  );
  const stepStmt = db.prepare(
    'INSERT INTO approval_steps (id, workflow_id, approval_level, approver_role_id, sequence_number, is_mandatory) VALUES (?, ?, ?, ?, ?, 1)'
  );
  const outSteps = [
    [1, 'DEPT_HOD'],
    [2, 'BIOMED_DEPT'],
    [3, 'ADMIN_DEPT'],
    [4, 'SEC_SUPERVISOR'],
    [5, 'SEC_OPERATOR'],
  ];
  for (const [seq, rc] of outSteps) {
    if (roleByCode[rc]) {
      stepStmt.run(crypto.randomUUID(), wfOutId, seq, roleByCode[rc], seq);
    }
  }

  const wfInId = crypto.randomUUID();
  db.prepare('INSERT INTO approval_workflows (id, workflow_name, movement_type) VALUES (?, ?, ?)').run(
    wfInId,
    'Standard Hospital Inward Verification Workflow',
    'Inward'
  );
  const inSteps = [
    [1, 'SEC_OPERATOR'],
    [2, 'DEPT_HOD'],
    [3, 'BIOMED_DEPT'],
  ];
  for (const [seq, rc] of inSteps) {
    if (roleByCode[rc]) {
      stepStmt.run(crypto.randomUUID(), wfInId, seq, roleByCode[rc], seq);
    }
  }
}

export function generateDocumentNumber(moduleKey: 'OUTWARD' | 'INWARD' | 'TRANSFER' | 'REPAIR'): string {
  const fyRow = db
    .prepare('SELECT setting_value FROM system_settings WHERE setting_key = ?')
    .get('financial_year') as { setting_value: string } | undefined;
  const fy = fyRow?.setting_value || '2026-27';

  const row = db
    .prepare('SELECT prefix, next_sequence FROM gate_pass_prefixes WHERE module = ?')
    .get(moduleKey) as { prefix: string; next_sequence: number } | undefined;

  if (!row) {
    const prefix = moduleKey.slice(0, 3);
    db.prepare('INSERT INTO gate_pass_prefixes (id, module, prefix, next_sequence) VALUES (?, ?, ?, 2)').run(
      crypto.randomUUID(),
      moduleKey,
      prefix
    );
    return `${prefix}/${fy}/00001`;
  }

  const seq = row.next_sequence;
  db.prepare('UPDATE gate_pass_prefixes SET next_sequence = next_sequence + 1 WHERE module = ?').run(moduleKey);
  return `${row.prefix}/${fy}/${String(seq).padStart(5, '0')}`;
}

export function writeAuditLog(params: {
  userId?: string | null;
  username: string;
  action: string;
  module: string;
  recordId?: string | null;
  previousValue?: unknown;
  newValue?: unknown;
  ipAddress?: string | null;
}): void {
  db.prepare(
    `INSERT INTO audit_logs (id, user_id, username, action, module, record_id, previous_value, new_value, ip_address, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.userId ?? null,
    params.username,
    params.action,
    params.module,
    params.recordId ?? null,
    params.previousValue !== undefined ? JSON.stringify(params.previousValue) : null,
    params.newValue !== undefined ? JSON.stringify(params.newValue) : null,
    params.ipAddress ?? null,
    nowIsoIst()
  );
}

export function writeMasterChangeLog(params: {
  masterTable: string;
  recordId: string;
  action: string;
  changedBy?: string | null;
  changedByUsername: string;
  previousValue?: unknown;
  newValue?: unknown;
}): void {
  db.prepare(
    `INSERT INTO master_change_logs (id, master_table, record_id, action, changed_by, changed_by_username, previous_value, new_value, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    params.masterTable,
    params.recordId,
    params.action,
    params.changedBy ?? null,
    params.changedByUsername,
    params.previousValue !== undefined ? JSON.stringify(params.previousValue) : null,
    params.newValue !== undefined ? JSON.stringify(params.newValue) : null,
    nowIsoIst()
  );
}

export function createNotification(params: {
  recipientUserId?: string | null;
  recipientRole?: string | null;
  type: string;
  title: string;
  message: string;
  module?: string;
  recordId?: string;
}): void {
  db.prepare(
    `INSERT INTO notifications (id, recipient_user_id, recipient_role, notification_type, title, message, module, record_id, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    crypto.randomUUID(),
    params.recipientUserId ?? null,
    params.recipientRole ?? null,
    params.type,
    params.title,
    params.message,
    params.module ?? null,
    params.recordId ?? null,
    nowIsoIst()
  );
}

/**
 * Seeds realistic hospital assets, software licenses, custody records,
 * and the Section 24 Partial Return test dataset (40 outward -> 20 inward -> 10 inward -> 10 pending)
 * anchored to the initial Super Administrator account.
 */
export function seedOperationalHospitalData(superAdminId: string): void {
  const existingAssets = db.prepare('SELECT COUNT(*) as cnt FROM assets').get() as { cnt: number };
  if (existingAssets.cnt > 0) return;

  const getOne = (sql: string, ...args: SqlVal[]) =>
    (db.prepare(sql).get(...args) as { id: string } | undefined)?.id ?? null;

  const deptBio = getOne("SELECT id FROM departments WHERE code='BIO'")!;
  const deptIt = getOne("SELECT id FROM departments WHERE code='IT'")!;
  const deptRad = getOne("SELECT id FROM departments WHERE code='RAD'")!;
  const deptLab = getOne("SELECT id FROM departments WHERE code='LAB'")!;
  const deptNur = getOne("SELECT id FROM departments WHERE code='NUR'")!;
  const deptMnt = getOne("SELECT id FROM departments WHERE code='MNT'")!;
  const deptPhm = getOne("SELECT id FROM departments WHERE code='PHM'")!;
  const deptAdm = getOne("SELECT id FROM departments WHERE code='ADM'")!;

  const locIcu = getOne("SELECT id FROM locations WHERE code='LOC-ICU'");
  const locSrv = getOne("SELECT id FROM locations WHERE code='LOC-SRV'");
  const locBio = getOne("SELECT id FROM locations WHERE code='LOC-BIO'");
  const locLab = getOne("SELECT id FROM locations WHERE code='LOC-LAB'");
  const locRad = getOne("SELECT id FROM locations WHERE code='LOC-RAD'");
  const locPhm = getOne("SELECT id FROM locations WHERE code='LOC-PHM'");
  const locMnt = getOne("SELECT id FROM locations WHERE code='LOC-MNT'");

  const vMedTech = getOne("SELECT id FROM vendors WHERE code='VND-001'")!;
  const vPhilips = getOne("SELECT id FROM vendors WHERE code='VND-002'")!;
  const vApex = getOne("SELECT id FROM vendors WHERE code='VND-003'")!;
  const vVolt = getOne("SELECT id FROM vendors WHERE code='VND-004'")!;

  const atFixed = getOne("SELECT id FROM asset_types WHERE code='FIXED'")!;
  const atTangible = getOne("SELECT id FROM asset_types WHERE code='TANGIBLE'")!;
  const atIntangible = getOne("SELECT id FROM asset_types WHERE code='INTANGIBLE'")!;

  const catBio = getOne("SELECT id FROM asset_categories WHERE code='BIO'")!;
  const catMed = getOne("SELECT id FROM asset_categories WHERE code='MED'")!;
  const catSrv = getOne("SELECT id FROM asset_categories WHERE code='SRV'")!;
  const catIt = getOne("SELECT id FROM asset_categories WHERE code='IT'")!;
  const catLab = getOne("SELECT id FROM asset_categories WHERE code='LAB'")!;
  const catRad = getOne("SELECT id FROM asset_categories WHERE code='RAD'")!;
  const catElc = getOne("SELECT id FROM asset_categories WHERE code='ELC'")!;
  const catPrt = getOne("SELECT id FROM asset_categories WHERE code='PRT'")!;
  const catSwl = getOne("SELECT id FROM asset_categories WHERE code='SWL'")!;

  const subMon = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-MON'");
  const subVnt = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-VNT'");
  const subInf = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-INF'");
  const subSrv = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-SRV'");
  const subWs = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-WS'");
  const subAnl = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-ANL'");
  const subImg = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-IMG'");
  const subUps = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-UPS'");
  const subHis = getOne("SELECT id FROM asset_subcategories WHERE code='SUB-HIS'");

  const condExc = getOne("SELECT id FROM asset_conditions WHERE code='EXC'")!;
  const condGood = getOne("SELECT id FROM asset_conditions WHERE code='GOOD'")!;
  const condUrep = getOne("SELECT id FROM asset_conditions WHERE code='UREP'")!;

  const statAct = getOne("SELECT id FROM asset_statuses WHERE code='ACT'")!;
  const statOut = getOne("SELECT id FROM asset_statuses WHERE code='OUT'")!;
  const statUrep = getOne("SELECT id FROM asset_statuses WHERE code='UREP'")!;

  const emp101 = getOne("SELECT id FROM employees WHERE employee_id='HLGRH-101'");
  const emp102 = getOne("SELECT id FROM employees WHERE employee_id='HLGRH-102'");
  const emp103 = getOne("SELECT id FROM employees WHERE employee_id='HLGRH-103'");
  const emp105 = getOne("SELECT id FROM employees WHERE employee_id='HLGRH-105'");
  const emp106 = getOne("SELECT id FROM employees WHERE employee_id='HLGRH-106'");
  const emp107 = getOne("SELECT id FROM employees WHERE employee_id='HLGRH-107'");

  const insertAsset = db.prepare(`
    INSERT INTO assets (
      id, asset_uid, asset_code, asset_name, category_id, subcategory_id, asset_type_id,
      description, manufacturer, model_number, serial_number, barcode, qr_code_payload,
      quantity, unit, purchase_date, purchase_cost, invoice_number,
      warranty_start_date, warranty_end_date, amc_start_date, amc_end_date,
      vendor_id, current_department_id, current_location_id, assigned_employee_id,
      condition_id, status_id, created_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sampleAssets = [
    {
      uid: 'AST-2026-0001',
      code: 'HLGRH-AST-0001',
      name: 'Philips IntelliVue MX700 Patient Monitor (Batch)',
      cat: catBio,
      sub: subMon,
      type: atFixed,
      desc: 'Multi-parameter ICU patient monitoring units with ECG, NIBP, SpO2',
      mfg: 'Philips Healthcare',
      model: 'IntelliVue MX700',
      sn: 'PHI-MX700-BATCH-40',
      qty: 40,
      unit: 'Nos',
      pDate: '2024-05-14',
      cost: 4800000,
      inv: 'INV/PHI/24-25/119',
      wStart: '2024-05-14',
      wEnd: '2026-05-14',
      aStart: '2026-05-15',
      aEnd: '2027-05-14',
      vendor: vPhilips,
      dept: deptBio,
      loc: locIcu,
      emp: emp102,
      cond: condGood,
      stat: statOut,
    },
    {
      uid: 'AST-2026-0002',
      code: 'HLGRH-AST-0002',
      name: 'Drager Evita V600 ICU Ventilator',
      cat: catMed,
      sub: subVnt,
      type: atFixed,
      desc: 'Critical care mechanical ventilator with neonatal/adult module',
      mfg: 'Drager Medical',
      model: 'Evita V600',
      sn: 'DRG-V600-88412',
      qty: 1,
      unit: 'Unit',
      pDate: '2025-01-20',
      cost: 1650000,
      inv: 'INV/MED/24-25/402',
      wStart: '2025-01-20',
      wEnd: '2027-01-20',
      aStart: '2027-01-21',
      aEnd: '2028-01-20',
      vendor: vMedTech,
      dept: deptNur,
      loc: locIcu,
      emp: emp107,
      cond: condExc,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0003',
      code: 'HLGRH-AST-0003',
      name: 'B.Braun Perfusor Space Syringe Pump (Batch)',
      cat: catBio,
      sub: subInf,
      type: atFixed,
      desc: 'Precision volumetric infusion pumps for ICU & OT',
      mfg: 'B.Braun',
      model: 'Perfusor Space',
      sn: 'BBR-INF-2025-24',
      qty: 24,
      unit: 'Nos',
      pDate: '2024-09-10',
      cost: 1440000,
      inv: 'INV/MED/24-25/291',
      wStart: '2024-09-10',
      wEnd: '2026-09-10',
      aStart: '2026-09-11',
      aEnd: '2027-09-10',
      vendor: vMedTech,
      dept: deptBio,
      loc: locBio,
      emp: emp102,
      cond: condGood,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0004',
      code: 'HLGRH-AST-0004',
      name: 'Dell PowerEdge R750 HIS Primary Server',
      cat: catSrv,
      sub: subSrv,
      type: atFixed,
      desc: 'Dual Xeon Gold rack server hosting Hospital Information System',
      mfg: 'Dell Technologies',
      model: 'PowerEdge R750',
      sn: 'DELL-R750-IND9921',
      qty: 1,
      unit: 'Unit',
      pDate: '2025-03-04',
      cost: 920000,
      inv: 'INV/APEX/24-25/881',
      wStart: '2025-03-04',
      wEnd: '2028-03-04',
      aStart: '2025-03-04',
      aEnd: '2028-03-04',
      vendor: vApex,
      dept: deptIt,
      loc: locSrv,
      emp: emp101,
      cond: condExc,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0005',
      code: 'HLGRH-AST-0005',
      name: 'Cobas c311 Biochemistry Auto-Analyzer',
      cat: catLab,
      sub: subAnl,
      type: atFixed,
      desc: 'Automated clinical chemistry analyzer for Central Pathology',
      mfg: 'Roche Diagnostics',
      model: 'Cobas c311',
      sn: 'RCH-C311-55219',
      qty: 1,
      unit: 'Unit',
      pDate: '2023-11-12',
      cost: 2450000,
      inv: 'INV/MED/23-24/712',
      wStart: '2023-11-12',
      wEnd: '2025-11-12',
      aStart: '2025-11-13',
      aEnd: '2026-12-30',
      vendor: vMedTech,
      dept: deptLab,
      loc: locLab,
      emp: emp105,
      cond: condUrep,
      stat: statUrep,
    },
    {
      uid: 'AST-2026-0006',
      code: 'HLGRH-AST-0006',
      name: 'GE Optima CT660 64-Slice CT Console',
      cat: catRad,
      sub: subImg,
      type: atFixed,
      desc: 'Radiology diagnostic imaging acquisition workstation',
      mfg: 'GE Healthcare',
      model: 'Optima CT660',
      sn: 'GE-CT660-77301',
      qty: 1,
      unit: 'Unit',
      pDate: '2023-07-08',
      cost: 18500000,
      inv: 'INV/GE/23-24/091',
      wStart: '2023-07-08',
      wEnd: '2025-07-08',
      aStart: '2025-07-09',
      aEnd: '2027-07-08',
      vendor: vPhilips,
      dept: deptRad,
      loc: locRad,
      emp: emp106,
      cond: condExc,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0007',
      code: 'HLGRH-AST-0007',
      name: 'APC Symmetra PX 40kVA Medical Online UPS',
      cat: catElc,
      sub: subUps,
      type: atFixed,
      desc: 'Redundant critical power backup for OT & ICU wings',
      mfg: 'Schneider Electric',
      model: 'Symmetra PX 40kVA',
      sn: 'APC-PX40-44109',
      qty: 1,
      unit: 'Unit',
      pDate: '2024-02-19',
      cost: 1180000,
      inv: 'INV/VLT/23-24/309',
      wStart: '2024-02-19',
      wEnd: '2026-02-19',
      aStart: '2026-02-20',
      aEnd: '2027-02-19',
      vendor: vVolt,
      dept: deptMnt,
      loc: locMnt,
      emp: emp103,
      cond: condGood,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0008',
      code: 'HLGRH-AST-0008',
      name: 'Portable Fingertip Pulse Oximeter Kit',
      cat: catPrt,
      sub: subMon,
      type: atTangible,
      desc: 'Portable ward triage pulse oximetry kits',
      mfg: 'Masimo',
      model: 'Rad-57',
      sn: 'MAS-R57-1092',
      qty: 15,
      unit: 'Nos',
      pDate: '2025-06-01',
      cost: 225000,
      inv: 'INV/MED/25-26/045',
      wStart: '2025-06-01',
      wEnd: '2027-06-01',
      aStart: null,
      aEnd: null,
      vendor: vMedTech,
      dept: deptPhm,
      loc: locPhm,
      emp: emp107,
      cond: condExc,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0009',
      code: 'HLGRH-AST-0009',
      name: 'HP ProDesk 600 G9 Pharmacy Billing Terminals',
      cat: catIt,
      sub: subWs,
      type: atFixed,
      desc: 'Desktop workstations with barcode scanners for Pharmacy',
      mfg: 'HP Inc.',
      model: 'ProDesk 600 G9',
      sn: 'HP-PD600-33210',
      qty: 8,
      unit: 'Nos',
      pDate: '2025-04-11',
      cost: 520000,
      inv: 'INV/APEX/25-26/118',
      wStart: '2025-04-11',
      wEnd: '2028-04-11',
      aStart: null,
      aEnd: null,
      vendor: vApex,
      dept: deptPhm,
      loc: locPhm,
      emp: emp101,
      cond: condExc,
      stat: statAct,
    },
    {
      uid: 'AST-2026-0010',
      code: 'HLGRH-AST-0010',
      name: 'Enterprise HIS & PACS Concurrent License Suite',
      cat: catSwl,
      sub: subHis,
      type: atIntangible,
      desc: 'Hospital-wide clinical EMR, Pharmacy, Lab & DICOM PACS annual license',
      mfg: 'Apex HealthSoft',
      model: 'Enterprise Suite v8',
      sn: 'LIC-HIS-2026-001',
      qty: 120,
      unit: 'License',
      pDate: '2026-04-01',
      cost: 1850000,
      inv: 'INV/APEX/26-27/003',
      wStart: '2026-04-01',
      wEnd: '2027-03-31',
      aStart: '2026-04-01',
      aEnd: '2027-03-31',
      vendor: vApex,
      dept: deptIt,
      loc: locSrv,
      emp: emp101,
      cond: condExc,
      stat: statAct,
    },
  ];

  const assetIds: Record<string, string> = {};
  for (const a of sampleAssets) {
    const id = crypto.randomUUID();
    assetIds[a.code] = id;
    const qrPayload = JSON.stringify({
      system: 'HAM-GPMS',
      hospital: 'Haria L G Rotary Hospital',
      asset_uid: a.uid,
      asset_code: a.code,
      serial_number: a.sn,
    });
    insertAsset.run(
      id, a.uid, a.code, a.name, a.cat, a.sub, a.type,
      a.desc, a.mfg, a.model, a.sn, a.code, qrPayload,
      a.qty, a.unit, a.pDate, a.cost, a.inv,
      a.wStart, a.wEnd, a.aStart, a.aEnd,
      a.vendor, a.dept, a.loc, a.emp,
      a.cond, a.stat, superAdminId
    );
  }

  // Software License Record for Intangible Asset
  db.prepare(
    `INSERT INTO software_licenses (id, asset_id, software_name, license_key_masked, license_type, seats_total, seats_used, renewal_date, vendor_id, department_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
  ).run(
    crypto.randomUUID(),
    assetIds['HLGRH-AST-0010'],
    'Apex Enterprise HIS + DICOM PACS',
    'HLGRH-XXXX-XXXX-8842',
    'Annual Enterprise Subscription',
    120,
    98,
    '2027-03-31',
    vApex,
    deptIt
  );

  // Custody Records
  const custodyStmt = db.prepare(
    `INSERT INTO asset_custody (id, asset_id, department_id, employee_id, location_id, assignment_date, acknowledged, acknowledged_at, is_current, remarks, created_by)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`
  );
  custodyStmt.run(crypto.randomUUID(), assetIds['HLGRH-AST-0001'], deptBio, emp102, locIcu, '2024-05-15', nowIsoIst(), 'Biomedical ICU Batch Custody', superAdminId);
  custodyStmt.run(crypto.randomUUID(), assetIds['HLGRH-AST-0002'], deptNur, emp107, locIcu, '2025-01-21', nowIsoIst(), 'ICU Ventilator Bed-01', superAdminId);
  custodyStmt.run(crypto.randomUUID(), assetIds['HLGRH-AST-0004'], deptIt, emp101, locSrv, '2025-03-05', nowIsoIst(), 'Primary HIS Server Custody', superAdminId);

  // =========================================================================
  // SEED EXACT PARTIAL RETURN RECONCILIATION SCENARIO (§9 & §24):
  // Outward Pass #1: 40 Philips Monitors sent for Calibration
  // Inward #1: 20 units received -> 20 pending
  // Inward #2: 10 units received -> 10 pending (ready for final 10 test!)
  // =========================================================================
  const purpCal = getOne("SELECT id FROM outward_purposes WHERE code='CAL'")!;
  const purpRep = getOne("SELECT id FROM outward_purposes WHERE code='REPAIR'")!;
  const inTypeCal = getOne("SELECT id FROM inward_types WHERE code='CAL_RET'")!;
  const inTypeRep = getOne("SELECT id FROM inward_types WHERE code='REP_RET'")!;
  const repStatSent = getOne("SELECT id FROM repair_statuses WHERE code='DISPATCHED'")!;

  const out1Id = crypto.randomUUID();
  const out1No = generateDocumentNumber('OUTWARD'); // OUT/2026-27/00001
  db.prepare(`
    INSERT INTO outward_gate_passes (
      id, pass_number, request_number, request_date, outward_date,
      requesting_department_id, requested_by, vendor_id, destination_name,
      destination_address, contact_person, mobile_number, purpose_id,
      expected_return_date, vehicle_number, driver_name, driver_mobile, challan_number,
      remarks, approval_status, current_approval_step, approved_by,
      security_verified_by, security_verified_at, actual_outward_at,
      security_remarks, return_status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Approved & Dispatched', 5, ?, ?, ?, ?, ?, 'Partially Returned')
  `).run(
    out1Id, out1No, 'REQ-OUT-0001', '2026-11-10', '2026-11-12',
    deptBio, superAdminId, vPhilips, 'Philips Healthcare Calibration Hub',
    '304 Solitaire Corporate Park, Ahmedabad', 'Deepak Nair', '9820144502', purpCal,
    '2026-12-28', 'GJ-15-AB-4412', 'Ramesh Yadav', '9879011223', 'CHL/BIO/2026/019',
    'Annual NABL calibration batch of 40 ICU Multiparameter Monitors',
    superAdminId, superAdminId, '2026-11-12T10:30:00Z', '2026-11-12T10:35:00Z',
    'Verified 40 sealed monitor boxes leaving Main Gate 1'
  );

  const out1ItemId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO outward_gate_pass_items (
      id, outward_pass_id, asset_id, asset_category_id, asset_code, asset_name,
      serial_number, quantity_outward, quantity_returned, condition_before_outward, remarks
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 40, 30, 'Good', 'Batch of 40 bedside monitors for calibration')
  `).run(
    out1ItemId, out1Id, assetIds['HLGRH-AST-0001'], catBio, 'HLGRH-AST-0001',
    'Philips IntelliVue MX700 Patient Monitor (Batch)', 'PHI-MX700-BATCH-40'
  );

  // First Partial Inward: 20 units
  const in1Id = crypto.randomUUID();
  const in1No = generateDocumentNumber('INWARD'); // IN/2026-27/00001
  db.prepare(`
    INSERT INTO inward_gate_passes (
      id, pass_number, inward_date, inward_time, inward_type_id, vendor_id,
      contact_details, challan_number, invoice_number, reference_outward_pass_id,
      receiving_department_id, receiving_location_id, received_by,
      security_verified_by, security_verified_at, vehicle_number, driver_name, remarks, approval_status
    ) VALUES (?, ?, '2026-11-24', '14:20:00', ?, ?, 'Deepak Nair · 9820144502', 'DC/PHI/901', 'CAL/26/401', ?, ?, ?, ?, ?, '2026-11-24T14:15:00Z', 'GJ-15-AB-4412', 'Ramesh Yadav', 'First partial return lot (20 of 40 calibrated monitors)', 'Verified & Accepted')
  `).run(in1Id, in1No, inTypeCal, vPhilips, out1Id, deptBio, locIcu, superAdminId, superAdminId);

  db.prepare(`
    INSERT INTO inward_gate_pass_items (
      id, inward_pass_id, outward_item_id, asset_id, asset_name, serial_number,
      quantity_received, quantity_accepted, quantity_rejected, condition_on_return, remarks
    ) VALUES (?, ?, ?, ?, ?, ?, 20, 20, 0, 'Excellent', 'Lot 1 calibration certificates verified')
  `).run(crypto.randomUUID(), in1Id, out1ItemId, assetIds['HLGRH-AST-0001'], 'Philips IntelliVue MX700 Patient Monitor (Batch)', 'PHI-MX700-01..20');

  const rt1 = crypto.randomUUID();
  db.prepare('INSERT INTO asset_return_transactions (id, outward_pass_id, inward_pass_id, return_date, recorded_by, remarks) VALUES (?, ?, ?, ?, ?, ?)').run(
    rt1, out1Id, in1Id, '2026-11-24', superAdminId, 'Partial return lot 1: 20 units received'
  );
  db.prepare('INSERT INTO asset_return_items (id, return_transaction_id, outward_item_id, quantity_returned, quantity_rejected, condition_status, serial_numbers_reconciled) VALUES (?, ?, ?, 20, 0, ?, ?)').run(
    crypto.randomUUID(), rt1, out1ItemId, 'Excellent', 'PHI-MX700-01..20'
  );

  // Second Partial Inward: 10 units (total returned = 30, pending = 10)
  const in2Id = crypto.randomUUID();
  const in2No = generateDocumentNumber('INWARD'); // IN/2026-27/00002
  db.prepare(`
    INSERT INTO inward_gate_passes (
      id, pass_number, inward_date, inward_time, inward_type_id, vendor_id,
      contact_details, challan_number, invoice_number, reference_outward_pass_id,
      receiving_department_id, receiving_location_id, received_by,
      security_verified_by, security_verified_at, vehicle_number, driver_name, remarks, approval_status
    ) VALUES (?, ?, '2026-12-05', '11:45:00', ?, ?, 'Deepak Nair · 9820144502', 'DC/PHI/945', 'CAL/26/438', ?, ?, ?, ?, ?, '2026-12-05T11:40:00Z', 'GJ-15-CD-1190', 'Imran Shaikh', 'Second partial return lot (10 of 40 monitors). Remaining 10 pending.', 'Verified & Accepted')
  `).run(in2Id, in2No, inTypeCal, vPhilips, out1Id, deptBio, locIcu, superAdminId, superAdminId);

  db.prepare(`
    INSERT INTO inward_gate_pass_items (
      id, inward_pass_id, outward_item_id, asset_id, asset_name, serial_number,
      quantity_received, quantity_accepted, quantity_rejected, condition_on_return, remarks
    ) VALUES (?, ?, ?, ?, ?, ?, 10, 10, 0, 'Excellent', 'Lot 2 calibrated units received in ICU')
  `).run(crypto.randomUUID(), in2Id, out1ItemId, assetIds['HLGRH-AST-0001'], 'Philips IntelliVue MX700 Patient Monitor (Batch)', 'PHI-MX700-21..30');

  const rt2 = crypto.randomUUID();
  db.prepare('INSERT INTO asset_return_transactions (id, outward_pass_id, inward_pass_id, return_date, recorded_by, remarks) VALUES (?, ?, ?, ?, ?, ?)').run(
    rt2, out1Id, in2Id, '2026-12-05', superAdminId, 'Partial return lot 2: 10 units received'
  );
  db.prepare('INSERT INTO asset_return_items (id, return_transaction_id, outward_item_id, quantity_returned, quantity_rejected, condition_status, serial_numbers_reconciled) VALUES (?, ?, ?, 10, 0, ?, ?)').run(
    crypto.randomUUID(), rt2, out1ItemId, 'Excellent', 'PHI-MX700-21..30'
  );

  // Outward Pass #2: Overdue Repair Item (Cobas c311 module)
  const out2Id = crypto.randomUUID();
  const out2No = generateDocumentNumber('OUTWARD'); // OUT/2026-27/00002
  db.prepare(`
    INSERT INTO outward_gate_passes (
      id, pass_number, request_number, request_date, outward_date,
      requesting_department_id, requested_by, vendor_id, destination_name,
      destination_address, contact_person, mobile_number, purpose_id,
      expected_return_date, vehicle_number, driver_name, driver_mobile, challan_number,
      remarks, approval_status, current_approval_step, approved_by,
      security_verified_by, security_verified_at, actual_outward_at,
      security_remarks, return_status
    ) VALUES (?, ?, ?, '2026-11-20', '2026-11-21', ?, ?, ?, 'MedTech Precision Services Pvt. Ltd.', 'Plot 42, MIDC Andheri East, Mumbai', 'Rohan Kulkarni', '9820144501', ?, '2026-12-01', 'MH-02-EQ-7811', 'Vikash Mishra', '9821055677', 'CHL/LAB/2026/007', 'Photometer lamp assembly & board repair', 'Approved & Dispatched', 5, ?, ?, '2026-11-21T09:15:00Z', '2026-11-21T09:20:00Z', 'Sealed crate verified at Security Gate', 'Overdue')
  `).run(
    out2Id, out2No, 'REQ-OUT-0002', deptLab, superAdminId, vMedTech, purpRep, superAdminId, superAdminId
  );
  db.prepare(`
    INSERT INTO outward_gate_pass_items (
      id, outward_pass_id, asset_id, asset_category_id, asset_code, asset_name,
      serial_number, quantity_outward, quantity_returned, condition_before_outward, remarks
    ) VALUES (?, ?, ?, ?, 'HLGRH-AST-0005', 'Cobas c311 Biochemistry Auto-Analyzer', 'RCH-C311-55219', 1, 0, 'Non-Functional', 'Sent for photometer repair')
  `).run(crypto.randomUUID(), out2Id, assetIds['HLGRH-AST-0005'], catLab);

  // Repair Request Linked to Outward Pass #2
  const rep1Id = crypto.randomUUID();
  const rep1No = generateDocumentNumber('REPAIR');
  db.prepare(`
    INSERT INTO repair_requests (
      id, repair_number, asset_id, reported_by, vendor_id, issue_description,
      quotation_number, estimated_cost, actual_cost, repair_status_id, outward_pass_id, approval_status, approved_by
    ) VALUES (?, ?, ?, ?, ?, 'Optical photometer calibration error code E-412 during morning QC run', 'QTN/MT/2026/891', 42500, 0, ?, ?, 'Approved', ?)
  `).run(rep1Id, rep1No, assetIds['HLGRH-AST-0005'], superAdminId, vMedTech, repStatSent, out2Id, superAdminId);

  db.prepare('INSERT INTO repair_history (id, repair_request_id, status_name, notes, updated_by) VALUES (?, ?, ?, ?, ?)').run(
    crypto.randomUUID(), rep1Id, 'Sent to Vendor', `Linked to Outward Gate Pass ${out2No}`, superAdminId
  );

  // Seed 1 Fresh Pending Outward Request for Approval & Security Queue demonstration
  const out3Id = crypto.randomUUID();
  const out3No = generateDocumentNumber('OUTWARD'); // OUT/2026-27/00003
  db.prepare(`
    INSERT INTO outward_gate_passes (
      id, pass_number, request_number, request_date, outward_date,
      requesting_department_id, requested_by, vendor_id, destination_name,
      destination_address, contact_person, mobile_number, purpose_id,
      expected_return_date, challan_number, remarks, approval_status, current_approval_step, return_status
    ) VALUES (?, ?, 'REQ-OUT-0003', '2026-12-16', '2026-12-18', ?, ?, ?, 'MedTech Precision Services Pvt. Ltd.', 'Plot 42, MIDC Andheri East', 'Rohan Kulkarni', '9820144501', ?, '2027-01-05', 'CHL/BIO/2026/025', 'Scheduled preventive AMC check for 12 Syringe Pumps', 'Pending Approval', 1, 'Approval Pending')
  `).run(out3Id, out3No, deptBio, superAdminId, vMedTech, purpRep);

  db.prepare(`
    INSERT INTO outward_gate_pass_items (
      id, outward_pass_id, asset_id, asset_category_id, asset_code, asset_name,
      serial_number, quantity_outward, quantity_returned, condition_before_outward
    ) VALUES (?, ?, ?, ?, 'HLGRH-AST-0003', 'B.Braun Perfusor Space Syringe Pump (Batch)', 'BBR-INF-2025-24', 12, 0, 'Good')
  `).run(crypto.randomUUID(), out3Id, assetIds['HLGRH-AST-0003'], catBio);

  // Seed Approval Steps for Outward #3
  const appStmt = db.prepare(
    'INSERT INTO approval_transactions (id, module, record_id, step_sequence, approver_role_name, decision) VALUES (?, ?, ?, ?, ?, ?)'
  );
  appStmt.run(crypto.randomUUID(), 'outward_gate_passes', out3Id, 1, 'Department HOD', 'Pending');
  appStmt.run(crypto.randomUUID(), 'outward_gate_passes', out3Id, 2, 'Biomedical Department', 'Pending');
  appStmt.run(crypto.randomUUID(), 'outward_gate_passes', out3Id, 3, 'Administration Department', 'Pending');
  appStmt.run(crypto.randomUUID(), 'outward_gate_passes', out3Id, 4, 'Security Supervisor', 'Pending');

  // Seed Notifications
  createNotification({
    recipientRole: 'Super Administrator',
    type: 'Overdue Return Alert',
    title: `Overdue Return: ${out2No}`,
    message: 'Cobas c311 Biochemistry Auto-Analyzer expected return date (01-12-2026) has passed.',
    module: 'returns',
    recordId: out2Id,
  });
  createNotification({
    recipientRole: 'Super Administrator',
    type: 'Partial Return Alert',
    title: `Partial Return Balance: ${out1No}`,
    message: '30 of 40 Philips IntelliVue MX700 monitors returned. 10 units remain pending.',
    module: 'returns',
    recordId: out1Id,
  });
  createNotification({
    recipientRole: 'Department HOD',
    type: 'Approval Alert',
    title: `Approval Required: ${out3No}`,
    message: '12 units of B.Braun Perfusor Space requested for outward movement.',
    module: 'approvals',
    recordId: out3Id,
  });

  // Seed Audit Log Entry
  writeAuditLog({
    userId: superAdminId,
    username: 'system',
    action: 'SYSTEM_INITIALIZED',
    module: 'System',
    newValue: { seeded_assets: sampleAssets.length, outward_passes: 3, inward_passes: 2 },
  });
}
