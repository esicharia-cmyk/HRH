export interface UserProfile {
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

export interface MasterItem {
  id: string;
  code?: string;
  name?: string;
  employee_id?: string;
  module?: string;
  prefix?: string;
  is_active: number;
  [key: string]: unknown;
}

export type MasterBundle = Record<string, MasterItem[]>;

export interface AssetRecord {
  id: string;
  asset_uid: string;
  asset_code: string;
  asset_name: string;
  category_id: string;
  category_name?: string;
  subcategory_id?: string | null;
  subcategory_name?: string | null;
  asset_type_id: string;
  asset_type_name?: string;
  description?: string | null;
  manufacturer?: string | null;
  model_number?: string | null;
  serial_number?: string | null;
  barcode?: string | null;
  qr_code_payload: string;
  quantity: number;
  unit: string;
  purchase_date?: string | null;
  purchase_cost: number;
  invoice_number?: string | null;
  warranty_start_date?: string | null;
  warranty_end_date?: string | null;
  amc_start_date?: string | null;
  amc_end_date?: string | null;
  vendor_id?: string | null;
  vendor_name?: string | null;
  current_department_id: string;
  department_name?: string;
  current_location_id?: string | null;
  location_name?: string | null;
  assigned_employee_id?: string | null;
  assigned_employee_name?: string | null;
  condition_id: string;
  condition_name?: string;
  status_id: string;
  status_name?: string;
  created_at: string;
}

export type MovementClassification = 'returnable' | 'non_returnable';

export interface OutwardPass {
  id: string;
  pass_number: string;
  request_number: string;
  request_date: string;
  outward_date: string;
  requesting_department_id: string;
  department_name?: string;
  requested_by: string;
  requested_by_name?: string;
  vendor_id?: string | null;
  vendor_name?: string | null;
  destination_name: string;
  destination_address?: string | null;
  contact_person?: string | null;
  mobile_number?: string | null;
  purpose_id: string;
  purpose_name?: string;
  expected_return_date?: string | null;
  vehicle_number?: string | null;
  driver_name?: string | null;
  challan_number?: string | null;
  remarks?: string | null;
  approval_status: string;
  return_status: string;
  computed_status?: string;
  days_overdue?: number;
  total_outward: number;
  total_returned: number;
  total_pending: number;
  has_returnable?: boolean;
  has_non_returnable?: boolean;
  total_returnable_qty?: number;
  total_non_returnable_qty?: number;
  total_expected_return_qty?: number;
  movement_category?: 'Returnable' | 'Non-Returnable' | 'Mixed';
  security_verified_by_name?: string | null;
  security_verified_at?: string | null;
  actual_outward_at?: string | null;
}

export interface OutwardPassItem {
  id: string;
  outward_pass_id: string;
  asset_id?: string | null;
  asset_category_id?: string | null;
  category_name?: string | null;
  asset_code?: string | null;
  asset_name: string;
  serial_number?: string | null;
  quantity_outward: number;
  quantity_returned: number;
  quantity_pending: number;
  condition_before_outward?: string | null;
  remarks?: string | null;
  movement_classification?: MovementClassification;
  vendor_id?: string | null;
  vendor_name?: string | null;
  destination_name?: string | null;
  purpose_id?: string | null;
  purpose_name?: string | null;
  expected_return_date?: string | null;
  expected_return_quantity?: number | null;
  expected_return_remarks?: string | null;
  non_returnable_purpose?: string | null;
  non_returnable_reason?: string | null;
  unit?: string | null;
  estimated_value?: number | null;
  book_value?: number | null;
  actual_dispatched_quantity?: number | null;
  actual_dispatch_date?: string | null;
  lifecycle_status?: string | null;
}

export interface InwardPass {
  id: string;
  pass_number: string;
  inward_date: string;
  inward_time: string;
  inward_type_id: string;
  inward_type_name?: string;
  vendor_id?: string | null;
  vendor_name?: string | null;
  contact_details?: string | null;
  challan_number?: string | null;
  invoice_number?: string | null;
  reference_outward_pass_id?: string | null;
  reference_outward_pass_number?: string | null;
  receiving_department_id: string;
  department_name?: string;
  location_name?: string | null;
  received_by?: string;
  received_by_name?: string;
  vehicle_number?: string | null;
  driver_name?: string | null;
  remarks?: string | null;
  approval_status: string;
  approved_by?: string | null;
  approved_at?: string | null;
  approval_remarks?: string | null;
  total_received: number;
  total_accepted: number;
  total_rejected: number;
}

export interface NonReturnableDashboardData {
  kpis: {
    totalMovements: number;
    totalDispatchedItems: number;
    totalDispatchedQty: number;
    pendingApprovalCount: number;
    approvedPendingDispatchCount: number;
    totalEstimatedValue: number;
    totalBookValue: number;
    consumablesIssuedQty: number;
    disposedScrappedQty: number;
    donatedQty: number;
    soldExchangedQty: number;
    monthlyMovements: number;
    topVendor: string;
    topDepartment: string;
  };
  charts: {
    monthlyTrend: Array<{ month: string; items: number; qty: number; value: number }>;
    departmentDistribution: Array<{ name: string; qty: number; value: number }>;
    purposeBreakdown: Array<{ name: string; count: number; qty: number; value: number }>;
    categoryBreakdown: Array<{ name: string; count: number; qty: number }>;
    vendorDistribution: Array<{ name: string; qty: number; value: number }>;
    statusBreakdown: Array<{ name: string; count: number }>;
  };
  register: Array<{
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
  }>;
}

export interface SmtpConfigDto {
  id?: string;
  provider: string;
  host: string;
  port: number;
  secure_mode: 'SSL' | 'TLS' | 'STARTTLS' | 'NONE';
  username: string;
  has_password: boolean;
  from_email: string;
  from_name: string;
  reply_to_email: string;
  is_active: boolean;
  last_tested_at: string | null;
  last_test_status: string | null;
  last_test_error: string | null;
  encryption_key_configured: boolean;
}

export interface EmailRuleDto {
  id: string;
  event_key: string;
  event_label: string;
  is_enabled: boolean;
  recipient_roles: string[];
  recipient_emails: string;
  notify_requester: boolean;
  notify_department_hod: boolean;
  notify_biomedical: boolean;
  notify_it: boolean;
  notify_admin: boolean;
  notify_security: boolean;
  notify_accounts: boolean;
  notify_vendor: boolean;
  reminder_days_before: number;
  overdue_escalation_days: number;
}

export interface EmailTemplateDto {
  id: string;
  template_key: string;
  event_key: string;
  template_name: string;
  subject_template: string;
  body_html_template: string;
  body_text_template: string;
  is_active: boolean;
}

