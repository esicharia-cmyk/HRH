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
  security_verified_by_name?: string | null;
  security_verified_at?: string | null;
  actual_outward_at?: string | null;
}

export interface OutwardPassItem {
  id: string;
  outward_pass_id: string;
  asset_id?: string | null;
  asset_code?: string | null;
  asset_name: string;
  serial_number?: string | null;
  quantity_outward: number;
  quantity_returned: number;
  quantity_pending: number;
  condition_before_outward?: string | null;
  remarks?: string | null;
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
  received_by_name?: string;
  vehicle_number?: string | null;
  driver_name?: string | null;
  remarks?: string | null;
  approval_status: string;
  total_received: number;
  total_accepted: number;
  total_rejected: number;
}
