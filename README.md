# HARIA L G ROTARY HOSPITAL — HAM-GPMS
**Hospital Asset & Gate Pass Management System**

HAM-GPMS is an enterprise hospital asset accountability and gate pass platform built for **Haria L G Rotary Hospital** (Timezone: `Asia/Kolkata`, Date Format: `DD-MM-YYYY`, Currency: `₹ INR`).

## Implemented Modules
1. **Authentication & 13-Role Governance**: First-run Super Administrator initialization, `scrypt` password hashing, forced initial password change, role-permission matrix, and login history.
2. **Dynamic Master Management (28 Masters)**: Editable, activatable/deactivatable masters for Departments, Designations, Employees, Vendors, Locations, Buildings, Floors, Rooms, Asset Categories/Subcategories/Types/Conditions/Statuses, Inward Types, Outward Purposes, Repair Statuses, Transfer Reasons, Prefixes, and Financial Years with Excel import/export and change history.
3. **Asset Registry & QR Tracking**: Fixed, Tangible, and Intangible assets (with Software License seat/renewal management), duplicate serial number prevention, custody assignments, document uploads, and QR/Barcode lookup.
4. **Outward & Inward Gate Passes + Partial Return Reconciliation**: Atomic server-side calculation (`Pending = Approved & Dispatched Outward - Accepted Returned`), multi-lot inward receipts, excess return prevention, overdue flagging, and printable PDF gate passes with QR codes.
5. **Multi-Level Approval Workflow & Security Gate Control**: Configurable approval chains, strict self-approval prevention, and dedicated Security Gate verification (quantities locked).
6. **Repair & AMC + Asset Transfers**: Vendor repair quotations/costs, outward/inward pass linking, and department transfers updating locations only after receiving acknowledgement.
7. **Management Dashboard, 26 Reports & Audit Trail**: Live KPIs, Recharts analytics, 26 filterable reports with Excel/PDF/CSV/Print exports, and immutable audit logs.

## Supabase PostgreSQL & Storage Setup
Run the SQL migrations in order inside your Supabase SQL Editor:
1. `supabase/migrations/001_schema.sql` — 43+ normalized tables, foreign keys, indexes, and generated `quantity_pending` column.
2. `supabase/migrations/002_functions_and_rls.sql` — `generate_document_number`, `fn_prevent_self_approval`, `fn_reconcile_inward_return`, and Row Level Security policies.
3. `supabase/migrations/003_seed.sql` — Default roles, departments, prefixes, and system settings.
4. `supabase/migrations/004_vercel_runtime.sql` — Login history table and runtime alignment columns for serverless API operations.

Configure Storage buckets in Supabase: `asset-images`, `purchase-invoices`, `inward-documents`, `outward-documents`, `repair-documents`, `vendor-quotations`, `gate-pass-pdfs`, `verification-documents`.

## Environment Variables
Copy `.env.example` to `.env` (or configure in Vercel Project Settings -> Environment Variables):
- `SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_URL`
- `SUPABASE_ANON_KEY` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY` (strictly server-side; never expose to the browser)
- `SESSION_SECRET` (production signing secret)

## Vercel Deployment
The repository includes `vercel.json` and `api/index.ts`, which expose the Express `/api/*` backend as a Vercel Serverless Function backed by Supabase Auth, PostgreSQL, and Storage. After setting the environment variables in Vercel and running migrations `001`–`004` in Supabase, deploy to Vercel and open the app URL to see the first-run **Create Super Administrator** setup screen.

## Local Run & Build
- `npm install`
- `npm run dev` (starts Express + Vite on port `3000`)
- `npm run build && npm start`
