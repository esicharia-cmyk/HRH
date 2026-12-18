-- ============================================================================
-- HAM-GPMS Performance Optimization Migration (005_performance_indexes.sql)
-- Safe, idempotent indexes for PostgreSQL / Supabase to accelerate filtering,
-- sorting, approval queues, gate-pass reconciliations, reports, and auth.
-- Execute in Supabase SQL Editor and redeploy Vercel.
-- ============================================================================

-- 1. Profiles & RBAC
CREATE INDEX IF NOT EXISTS idx_profiles_lower_username ON public.profiles (lower(username));
CREATE INDEX IF NOT EXISTS idx_profiles_lower_email ON public.profiles (lower(email));
CREATE INDEX IF NOT EXISTS idx_profiles_lower_emp_id ON public.profiles (lower(employee_id));
CREATE INDEX IF NOT EXISTS idx_profiles_role_id ON public.profiles (role_id);
CREATE INDEX IF NOT EXISTS idx_profiles_account_status ON public.profiles (account_status);
CREATE INDEX IF NOT EXISTS idx_role_permissions_role_granted ON public.role_permissions (role_id, granted);

-- 2. Assets & Custody & Documents & Licenses
CREATE INDEX IF NOT EXISTS idx_assets_created_at_desc ON public.assets (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_vendor_id ON public.assets (vendor_id);
CREATE INDEX IF NOT EXISTS idx_assets_type_id ON public.assets (asset_type_id);
CREATE INDEX IF NOT EXISTS idx_assets_location_id ON public.assets (current_location_id);
CREATE INDEX IF NOT EXISTS idx_assets_employee_id ON public.assets (assigned_employee_id);
CREATE INDEX IF NOT EXISTS idx_assets_lower_code ON public.assets (lower(asset_code));
CREATE INDEX IF NOT EXISTS idx_assets_lower_serial ON public.assets (lower(serial_number));
CREATE INDEX IF NOT EXISTS idx_assets_warranty_end ON public.assets (warranty_end_date);
CREATE INDEX IF NOT EXISTS idx_assets_amc_end ON public.assets (amc_end_date);

CREATE INDEX IF NOT EXISTS idx_asset_custody_asset_created ON public.asset_custody (asset_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_custody_is_current ON public.asset_custody (is_current);

CREATE INDEX IF NOT EXISTS idx_asset_documents_asset_created ON public.asset_documents (asset_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_asset_documents_related ON public.asset_documents (related_module, related_id);

CREATE INDEX IF NOT EXISTS idx_software_licenses_asset_id ON public.software_licenses (asset_id);
CREATE INDEX IF NOT EXISTS idx_software_licenses_renewal_date ON public.software_licenses (renewal_date);

-- 3. Outward & Inward Gate Passes & Returns
CREATE INDEX IF NOT EXISTS idx_outward_created_desc ON public.outward_gate_passes (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_outward_date_desc ON public.outward_gate_passes (outward_date DESC);
CREATE INDEX IF NOT EXISTS idx_outward_vendor_id ON public.outward_gate_passes (vendor_id);
CREATE INDEX IF NOT EXISTS idx_outward_requested_by ON public.outward_gate_passes (requested_by);
CREATE INDEX IF NOT EXISTS idx_outward_expected_return ON public.outward_gate_passes (expected_return_date);

CREATE INDEX IF NOT EXISTS idx_outward_items_pass_id ON public.outward_gate_pass_items (outward_pass_id);
CREATE INDEX IF NOT EXISTS idx_outward_items_asset_id ON public.outward_gate_pass_items (asset_id);

CREATE INDEX IF NOT EXISTS idx_inward_created_desc ON public.inward_gate_passes (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inward_date_desc ON public.inward_gate_passes (inward_date DESC);
CREATE INDEX IF NOT EXISTS idx_inward_dept_id ON public.inward_gate_passes (receiving_department_id);
CREATE INDEX IF NOT EXISTS idx_inward_vendor_id ON public.inward_gate_passes (vendor_id);

CREATE INDEX IF NOT EXISTS idx_inward_items_pass_id ON public.inward_gate_pass_items (inward_pass_id);
CREATE INDEX IF NOT EXISTS idx_inward_items_outward_item_id ON public.inward_gate_pass_items (outward_item_id);
CREATE INDEX IF NOT EXISTS idx_inward_items_asset_id ON public.inward_gate_pass_items (asset_id);

CREATE INDEX IF NOT EXISTS idx_return_txns_outward_pass ON public.asset_return_transactions (outward_pass_id);
CREATE INDEX IF NOT EXISTS idx_return_txns_inward_pass ON public.asset_return_transactions (inward_pass_id);
CREATE INDEX IF NOT EXISTS idx_return_items_txn_id ON public.asset_return_items (return_transaction_id);
CREATE INDEX IF NOT EXISTS idx_return_items_outward_item_id ON public.asset_return_items (outward_item_id);

-- 4. Approval Workflows & Transactions
CREATE INDEX IF NOT EXISTS idx_approval_workflows_type_active ON public.approval_workflows (movement_type, is_active);
CREATE INDEX IF NOT EXISTS idx_approval_steps_wf_seq ON public.approval_steps (workflow_id, sequence_number);
CREATE INDEX IF NOT EXISTS idx_approval_txns_module_record_seq ON public.approval_transactions (module, record_id, step_sequence);
CREATE INDEX IF NOT EXISTS idx_approval_txns_decision_decided ON public.approval_transactions (decision, decided_at DESC);

-- 5. Repairs & Transfers
CREATE INDEX IF NOT EXISTS idx_repair_requests_created_desc ON public.repair_requests (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_repair_requests_asset_id ON public.repair_requests (asset_id);
CREATE INDEX IF NOT EXISTS idx_repair_requests_vendor_id ON public.repair_requests (vendor_id);
CREATE INDEX IF NOT EXISTS idx_repair_requests_status_id ON public.repair_requests (repair_status_id);
CREATE INDEX IF NOT EXISTS idx_repair_requests_outward_pass_id ON public.repair_requests (outward_pass_id);
CREATE INDEX IF NOT EXISTS idx_repair_history_req_created ON public.repair_history (repair_request_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transfers_created_desc ON public.asset_transfers (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_date_desc ON public.asset_transfers (transfer_date DESC);
CREATE INDEX IF NOT EXISTS idx_transfers_status ON public.asset_transfers (status);
CREATE INDEX IF NOT EXISTS idx_transfers_from_dept ON public.asset_transfers (from_department_id);
CREATE INDEX IF NOT EXISTS idx_transfers_to_dept ON public.asset_transfers (to_department_id);
CREATE INDEX IF NOT EXISTS idx_transfer_items_transfer_id ON public.asset_transfer_items (transfer_id);
CREATE INDEX IF NOT EXISTS idx_transfer_items_asset_id ON public.asset_transfer_items (asset_id);

-- 6. Notifications, Login History & Logs
CREATE INDEX IF NOT EXISTS idx_notifications_created_desc ON public.notifications (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications (recipient_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_role_created ON public.notifications (recipient_role, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_is_read ON public.notifications (is_read);

CREATE INDEX IF NOT EXISTS idx_login_history_created_desc ON public.login_history (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_login_history_user_created ON public.login_history (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_master_change_logs_created_desc ON public.master_change_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_desc ON public.audit_logs (created_at DESC);
