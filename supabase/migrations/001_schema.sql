-- ============================================================================
-- HARIA L G ROTARY HOSPITAL — HAM-GPMS
-- Migration 001: Complete Normalized PostgreSQL Schema (Supabase Ready)
-- Timezone: Asia/Kolkata | Currency: INR (₹)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. ROLES, PERMISSIONS & USER PROFILES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  module TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'view','create','edit','delete','submit','approve','reject','verify','cancel','export','print','configure'
  )),
  description TEXT,
  UNIQUE(module, action)
);

CREATE TABLE IF NOT EXISTS public.role_permissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  role_id UUID NOT NULL REFERENCES public.roles(id) ON DELETE CASCADE,
  permission_id UUID NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  granted BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(role_id, permission_id)
);

-- ----------------------------------------------------------------------------
-- 2. ORGANIZATIONAL & LOCATION MASTERS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  head_name TEXT,
  description TEXT,
  location TEXT,
  contact_number TEXT,
  email TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.designations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employee_statuses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  department_id UUID REFERENCES public.departments(id),
  designation_id UUID REFERENCES public.designations(id),
  mobile_number TEXT,
  email TEXT,
  joining_date DATE,
  status TEXT NOT NULL DEFAULT 'Active',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  employee_id TEXT UNIQUE NOT NULL,
  employee_name TEXT NOT NULL,
  username TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL,
  mobile_number TEXT,
  department_id UUID REFERENCES public.departments(id),
  designation_id UUID REFERENCES public.designations(id),
  role_id UUID NOT NULL REFERENCES public.roles(id),
  account_status TEXT NOT NULL DEFAULT 'Active' CHECK (account_status IN ('Active', 'Inactive', 'Locked')),
  password_change_required BOOLEAN NOT NULL DEFAULT TRUE,
  account_expiry_date DATE,
  created_by UUID REFERENCES public.profiles(id),
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.buildings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.floors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  building_id UUID REFERENCES public.buildings(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.rooms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  floor_id UUID REFERENCES public.floors(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  building_id UUID REFERENCES public.buildings(id),
  floor_id UUID REFERENCES public.floors(id),
  department_id UUID REFERENCES public.departments(id),
  room_number TEXT,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 3. VENDOR & ASSET CLASSIFICATION MASTERS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vendor_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.vendors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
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
  vendor_category_id UUID REFERENCES public.vendor_categories(id),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  parent_category_id UUID REFERENCES public.asset_categories(id),
  asset_type_id UUID REFERENCES public.asset_types(id),
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_subcategories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  parent_category_id UUID NOT NULL REFERENCES public.asset_categories(id),
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(code, parent_category_id)
);

CREATE TABLE IF NOT EXISTS public.asset_conditions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_statuses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.inward_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.outward_purposes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  requires_return BOOLEAN NOT NULL DEFAULT TRUE,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.repair_statuses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.transfer_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Additional Configurable Masters (§5.14)
CREATE TABLE IF NOT EXISTS public.rejection_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.cancellation_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.document_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.transport_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.measurement_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.financial_years (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.gate_pass_prefixes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  module TEXT UNIQUE NOT NULL,
  prefix TEXT NOT NULL,
  next_sequence BIGINT NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.notification_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.approval_statuses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT UNIQUE NOT NULL,
  name TEXT UNIQUE NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

-- ----------------------------------------------------------------------------
-- 4. ASSET REGISTRY, DOCUMENTS, CUSTODY & SOFTWARE LICENSES
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_uid TEXT UNIQUE NOT NULL,
  asset_code TEXT UNIQUE NOT NULL,
  asset_name TEXT NOT NULL,
  category_id UUID NOT NULL REFERENCES public.asset_categories(id),
  subcategory_id UUID REFERENCES public.asset_subcategories(id),
  asset_type_id UUID NOT NULL REFERENCES public.asset_types(id),
  description TEXT,
  manufacturer TEXT,
  model_number TEXT,
  serial_number TEXT UNIQUE,
  barcode TEXT UNIQUE,
  qr_code_payload TEXT NOT NULL,
  quantity NUMERIC(12,2) NOT NULL DEFAULT 1,
  unit TEXT NOT NULL DEFAULT 'Nos',
  purchase_date DATE,
  purchase_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  invoice_number TEXT,
  warranty_start_date DATE,
  warranty_end_date DATE,
  amc_start_date DATE,
  amc_end_date DATE,
  vendor_id UUID REFERENCES public.vendors(id),
  current_department_id UUID NOT NULL REFERENCES public.departments(id),
  current_location_id UUID REFERENCES public.locations(id),
  assigned_employee_id UUID REFERENCES public.employees(id),
  condition_id UUID NOT NULL REFERENCES public.asset_conditions(id),
  status_id UUID NOT NULL REFERENCES public.asset_statuses(id),
  photo_path TEXT,
  invoice_path TEXT,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.software_licenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES public.assets(id) ON DELETE CASCADE,
  software_name TEXT NOT NULL,
  license_key_masked TEXT,
  license_type TEXT NOT NULL,
  seats_total INTEGER NOT NULL DEFAULT 1,
  seats_used INTEGER NOT NULL DEFAULT 0,
  renewal_date DATE,
  vendor_id UUID REFERENCES public.vendors(id),
  department_id UUID REFERENCES public.departments(id),
  status TEXT NOT NULL DEFAULT 'Active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID REFERENCES public.assets(id) ON DELETE CASCADE,
  bucket TEXT NOT NULL,
  file_name TEXT NOT NULL,
  storage_path TEXT NOT NULL,
  mime_type TEXT,
  file_size BIGINT,
  document_type TEXT,
  uploaded_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_custody (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES public.assets(id) ON DELETE CASCADE,
  department_id UUID NOT NULL REFERENCES public.departments(id),
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  location_id UUID REFERENCES public.locations(id),
  assignment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  handover_date DATE,
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  acknowledged_at TIMESTAMPTZ,
  is_current BOOLEAN NOT NULL DEFAULT TRUE,
  remarks TEXT,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. OUTWARD & INWARD GATE PASSES & PARTIAL RETURN RECONCILIATION
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.outward_gate_passes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_number TEXT UNIQUE NOT NULL,
  request_number TEXT UNIQUE NOT NULL,
  request_date DATE NOT NULL DEFAULT CURRENT_DATE,
  outward_date DATE NOT NULL DEFAULT CURRENT_DATE,
  requesting_department_id UUID NOT NULL REFERENCES public.departments(id),
  requested_by UUID NOT NULL REFERENCES public.profiles(id),
  vendor_id UUID REFERENCES public.vendors(id),
  destination_name TEXT NOT NULL,
  destination_address TEXT,
  contact_person TEXT,
  mobile_number TEXT,
  purpose_id UUID NOT NULL REFERENCES public.outward_purposes(id),
  expected_return_date DATE,
  vehicle_number TEXT,
  driver_name TEXT,
  driver_mobile TEXT,
  challan_number TEXT,
  remarks TEXT,
  approval_status TEXT NOT NULL DEFAULT 'Pending Approval',
  approved_by UUID REFERENCES public.profiles(id),
  security_verified_by UUID REFERENCES public.profiles(id),
  security_verified_at TIMESTAMPTZ,
  actual_outward_at TIMESTAMPTZ,
  security_remarks TEXT,
  return_status TEXT NOT NULL DEFAULT 'Approval Pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.outward_gate_pass_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outward_pass_id UUID NOT NULL REFERENCES public.outward_gate_passes(id) ON DELETE CASCADE,
  asset_id UUID REFERENCES public.assets(id),
  asset_category_id UUID REFERENCES public.asset_categories(id),
  asset_code TEXT,
  asset_name TEXT NOT NULL,
  serial_number TEXT,
  quantity_outward NUMERIC(12,2) NOT NULL CHECK (quantity_outward > 0),
  quantity_returned NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (quantity_returned >= 0),
  quantity_pending NUMERIC(12,2) GENERATED ALWAYS AS (quantity_outward - quantity_returned) STORED,
  condition_before_outward TEXT,
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.inward_gate_passes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pass_number TEXT UNIQUE NOT NULL,
  inward_date DATE NOT NULL DEFAULT CURRENT_DATE,
  inward_time TIME NOT NULL DEFAULT CURRENT_TIME,
  inward_type_id UUID NOT NULL REFERENCES public.inward_types(id),
  vendor_id UUID REFERENCES public.vendors(id),
  contact_details TEXT,
  challan_number TEXT,
  invoice_number TEXT,
  reference_outward_pass_id UUID REFERENCES public.outward_gate_passes(id),
  receiving_department_id UUID NOT NULL REFERENCES public.departments(id),
  receiving_location_id UUID REFERENCES public.locations(id),
  received_by UUID NOT NULL REFERENCES public.profiles(id),
  security_verified_by UUID REFERENCES public.profiles(id),
  security_verified_at TIMESTAMPTZ,
  vehicle_number TEXT,
  driver_name TEXT,
  remarks TEXT,
  approval_status TEXT NOT NULL DEFAULT 'Verified & Accepted',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.inward_gate_pass_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inward_pass_id UUID NOT NULL REFERENCES public.inward_gate_passes(id) ON DELETE CASCADE,
  outward_item_id UUID REFERENCES public.outward_gate_pass_items(id),
  asset_id UUID REFERENCES public.assets(id),
  asset_name TEXT NOT NULL,
  serial_number TEXT,
  quantity_received NUMERIC(12,2) NOT NULL CHECK (quantity_received > 0),
  quantity_accepted NUMERIC(12,2) NOT NULL CHECK (quantity_accepted >= 0),
  quantity_rejected NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (quantity_rejected >= 0),
  condition_on_return TEXT,
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_return_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outward_pass_id UUID NOT NULL REFERENCES public.outward_gate_passes(id),
  inward_pass_id UUID NOT NULL REFERENCES public.inward_gate_passes(id),
  return_date DATE NOT NULL DEFAULT CURRENT_DATE,
  recorded_by UUID NOT NULL REFERENCES public.profiles(id),
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_return_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_transaction_id UUID NOT NULL REFERENCES public.asset_return_transactions(id) ON DELETE CASCADE,
  outward_item_id UUID NOT NULL REFERENCES public.outward_gate_pass_items(id),
  quantity_returned NUMERIC(12,2) NOT NULL CHECK (quantity_returned >= 0),
  quantity_rejected NUMERIC(12,2) NOT NULL DEFAULT 0,
  condition_status TEXT,
  serial_numbers_reconciled TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 6. APPROVAL WORKFLOWS, REPAIRS, TRANSFERS & VERIFICATIONS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.approval_workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_name TEXT NOT NULL,
  department_id UUID REFERENCES public.departments(id),
  asset_category_id UUID REFERENCES public.asset_categories(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('Outward', 'Inward', 'Transfer', 'Repair')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.approval_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES public.approval_workflows(id) ON DELETE CASCADE,
  approval_level INTEGER NOT NULL,
  approver_role_id UUID NOT NULL REFERENCES public.roles(id),
  approver_department_id UUID REFERENCES public.departments(id),
  sequence_number INTEGER NOT NULL,
  is_mandatory BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS public.approval_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  module TEXT NOT NULL,
  record_id UUID NOT NULL,
  step_sequence INTEGER NOT NULL,
  approver_role_name TEXT NOT NULL,
  approver_id UUID REFERENCES public.profiles(id),
  decision TEXT NOT NULL CHECK (decision IN ('Pending', 'Approved', 'Rejected', 'Sent Back')),
  remarks TEXT,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.repair_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_number TEXT UNIQUE NOT NULL,
  asset_id UUID NOT NULL REFERENCES public.assets(id),
  reported_by UUID NOT NULL REFERENCES public.profiles(id),
  vendor_id UUID REFERENCES public.vendors(id),
  issue_description TEXT NOT NULL,
  quotation_number TEXT,
  estimated_cost NUMERIC(14,2) DEFAULT 0,
  actual_cost NUMERIC(14,2) DEFAULT 0,
  repair_status_id UUID REFERENCES public.repair_statuses(id),
  outward_pass_id UUID REFERENCES public.outward_gate_passes(id),
  inward_pass_id UUID REFERENCES public.inward_gate_passes(id),
  approval_status TEXT NOT NULL DEFAULT 'Pending Approval',
  approved_by UUID REFERENCES public.profiles(id),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.repair_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_request_id UUID NOT NULL REFERENCES public.repair_requests(id) ON DELETE CASCADE,
  status_name TEXT NOT NULL,
  notes TEXT,
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_number TEXT UNIQUE NOT NULL,
  from_department_id UUID NOT NULL REFERENCES public.departments(id),
  to_department_id UUID NOT NULL REFERENCES public.departments(id),
  from_location_id UUID REFERENCES public.locations(id),
  to_location_id UUID REFERENCES public.locations(id),
  transfer_reason_id UUID NOT NULL REFERENCES public.transfer_reasons(id),
  requested_by UUID NOT NULL REFERENCES public.profiles(id),
  approved_by UUID REFERENCES public.profiles(id),
  handed_over_by UUID REFERENCES public.profiles(id),
  received_by UUID REFERENCES public.profiles(id),
  transfer_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'Pending Approval',
  acknowledged BOOLEAN NOT NULL DEFAULT FALSE,
  acknowledged_at TIMESTAMPTZ,
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.asset_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id UUID NOT NULL REFERENCES public.asset_transfers(id) ON DELETE CASCADE,
  asset_id UUID NOT NULL REFERENCES public.assets(id),
  remarks TEXT
);

CREATE TABLE IF NOT EXISTS public.asset_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES public.assets(id),
  verified_by UUID NOT NULL REFERENCES public.profiles(id),
  verification_date DATE NOT NULL DEFAULT CURRENT_DATE,
  location_id UUID REFERENCES public.locations(id),
  condition_id UUID REFERENCES public.asset_conditions(id),
  status TEXT NOT NULL DEFAULT 'Verified',
  remarks TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 7. NOTIFICATIONS, AUDIT LOGS, MASTER HISTORY & SYSTEM SETTINGS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id UUID REFERENCES public.profiles(id),
  recipient_role TEXT,
  notification_type TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  module TEXT,
  record_id UUID,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id),
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  module TEXT NOT NULL,
  record_id TEXT,
  previous_value JSONB,
  new_value JSONB,
  ip_address TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.master_change_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  master_table TEXT NOT NULL,
  record_id TEXT NOT NULL,
  action TEXT NOT NULL,
  changed_by UUID REFERENCES public.profiles(id),
  changed_by_username TEXT NOT NULL,
  previous_value JSONB,
  new_value JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.system_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  setting_key TEXT UNIQUE NOT NULL,
  setting_value TEXT NOT NULL,
  description TEXT,
  updated_by UUID REFERENCES public.profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for high-volume queries
CREATE INDEX IF NOT EXISTS idx_assets_dept ON public.assets(current_department_id);
CREATE INDEX IF NOT EXISTS idx_assets_cat ON public.assets(category_id);
CREATE INDEX IF NOT EXISTS idx_assets_status ON public.assets(status_id);
CREATE INDEX IF NOT EXISTS idx_outward_dept ON public.outward_gate_passes(requesting_department_id);
CREATE INDEX IF NOT EXISTS idx_outward_status ON public.outward_gate_passes(approval_status, return_status);
CREATE INDEX IF NOT EXISTS idx_inward_ref ON public.inward_gate_passes(reference_outward_pass_id);
CREATE INDEX IF NOT EXISTS idx_audit_module ON public.audit_logs(module, created_at DESC);
