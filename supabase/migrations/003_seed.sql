-- ============================================================================
-- HARIA L G ROTARY HOSPITAL — HAM-GPMS
-- Migration 003: Hospital Masters & Operational Seed Data
-- ============================================================================

INSERT INTO public.roles (code, name, description, is_system) VALUES
('SUPER_ADMIN', 'Super Administrator', 'Complete authority over users, masters, workflows, and system settings', TRUE),
('HOSP_ADMIN', 'Hospital Administrator', 'Hospital-wide operational and approval authority', TRUE),
('IT_DEPT', 'IT Department', 'Manages IT, Computers, Servers, Networking and Software Licenses', TRUE),
('BIOMED_DEPT', 'Biomedical Department', 'Manages Medical, Biomedical, Lab, Radiology and OT Equipment', TRUE),
('MAINT_DEPT', 'Maintenance Department', 'Manages Electrical, HVAC, Infrastructure and Facility Equipment', TRUE),
('PURCHASE_DEPT', 'Purchase Department', 'Manages Vendor onboarding, POs and New Inward Receipts', TRUE),
('ACCOUNTS_DEPT', 'Accounts Department', 'Reviews asset valuation, invoices and repair costs', TRUE),
('ADMIN_DEPT', 'Administration Department', 'General administration and asset custody coordination', TRUE),
('DEPT_HOD', 'Department HOD', 'Departmental Head approval for requests and transfers', TRUE),
('DEPT_USER', 'Department User', 'Raises outward, repair, and transfer requests for assigned department', TRUE),
('SEC_SUPERVISOR', 'Security Supervisor', 'Supervises security gates and verifies outward movements', TRUE),
('SEC_OPERATOR', 'Security Gate Operator', 'Verifies physical inward/outward movement without modifying approved quantities', TRUE),
('MGMT_AUDITOR', 'Management / Auditor', 'Read-only access to management dashboard, reports, and audit trail', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.gate_pass_prefixes (module, prefix, next_sequence) VALUES
('OUTWARD', 'OUT', 1),
('INWARD', 'IN', 1),
('TRANSFER', 'TRF', 1),
('REPAIR', 'REP', 1)
ON CONFLICT (module) DO NOTHING;

INSERT INTO public.departments (code, name, head_name, location, contact_number, email) VALUES
('IT', 'IT', 'Rajesh Mehta', 'Admin Block - 2nd Floor', '0260-2401101', 'it@rotaryhospital.org'),
('BIO', 'Biomedical', 'Dr. Sneha Kulkarni', 'Biomedical Wing - Ground Floor', '0260-2401102', 'biomedical@rotaryhospital.org'),
('MNT', 'Maintenance', 'Suresh Patel', 'Utility Annex', '0260-2401103', 'maintenance@rotaryhospital.org'),
('ADM', 'Administration', 'Anil Deshmukh', 'Main Block - 1st Floor', '0260-2401104', 'admin@rotaryhospital.org'),
('LAB', 'Laboratory', 'Dr. Kavita Shah', 'Diagnostic Wing - 1st Floor', '0260-2401105', 'lab@rotaryhospital.org'),
('RAD', 'Radiology', 'Dr. Vikram Joshi', 'Imaging Center - Ground Floor', '0260-2401106', 'radiology@rotaryhospital.org'),
('PHM', 'Pharmacy', 'Manish Desai', 'Main Lobby - Ground Floor', '0260-2401107', 'pharmacy@rotaryhospital.org'),
('NUR', 'Nursing', 'Matron Sunita Nair', 'ICU & Wards - 3rd Floor', '0260-2401108', 'nursing@rotaryhospital.org')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.asset_types (code, name, description) VALUES
('FIXED', 'Fixed Asset', 'Long-term medical, IT, electrical, and infrastructure equipment'),
('TANGIBLE', 'Tangible Asset', 'Portable devices, tools, instruments, and movable equipment'),
('INTANGIBLE', 'Intangible Asset', 'Software licenses, HIS modules, digital assets, and IP')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.system_settings (setting_key, setting_value, description) VALUES
('hospital_name', 'Haria L G Rotary Hospital', 'Official institution name'),
('app_name', 'HAM-GPMS', 'Application short name'),
('financial_year', '2026-27', 'Active financial year for document numbering'),
('date_format', 'DD-MM-YYYY', 'Regional display date format'),
('timezone', 'Asia/Kolkata', 'Hospital timezone'),
('currency_symbol', '₹', 'Indian Rupee currency symbol'),
('asset_code_prefix', 'HLGRH-AST', 'Prefix for generated asset codes')
ON CONFLICT (setting_key) DO NOTHING;
