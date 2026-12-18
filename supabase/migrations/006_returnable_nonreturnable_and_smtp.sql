-- ============================================================================
-- HARIA L G ROTARY HOSPITAL — HAM-GPMS
-- Migration 006: Returnable & Non-Returnable Classification, Disposal Lifecycle,
--                Inward Approval & SMTP Email Integration (Outbox + Logs + Rules)
-- Safe to run multiple times (idempotent).
-- ============================================================================

-- 1. Outward Gate Pass Header & Line Item Enhancements
ALTER TABLE public.outward_gate_passes
  ADD COLUMN IF NOT EXISTS has_returnable BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS has_non_returnable BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS total_returnable_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_non_returnable_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_expected_return_qty NUMERIC(12,2) NOT NULL DEFAULT 0;

ALTER TABLE public.outward_gate_pass_items
  ADD COLUMN IF NOT EXISTS movement_classification TEXT NOT NULL DEFAULT 'returnable',
  ADD COLUMN IF NOT EXISTS vendor_id UUID REFERENCES public.vendors(id),
  ADD COLUMN IF NOT EXISTS destination_name TEXT,
  ADD COLUMN IF NOT EXISTS purpose_id UUID REFERENCES public.outward_purposes(id),
  ADD COLUMN IF NOT EXISTS purpose_name TEXT,
  ADD COLUMN IF NOT EXISTS expected_return_date DATE,
  ADD COLUMN IF NOT EXISTS expected_return_quantity NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS expected_return_remarks TEXT,
  ADD COLUMN IF NOT EXISTS non_returnable_purpose TEXT,
  ADD COLUMN IF NOT EXISTS non_returnable_reason TEXT,
  ADD COLUMN IF NOT EXISTS unit TEXT DEFAULT 'Nos',
  ADD COLUMN IF NOT EXISTS estimated_value NUMERIC(14,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS book_value NUMERIC(14,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS actual_dispatched_quantity NUMERIC(12,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS actual_dispatch_date TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS lifecycle_status TEXT DEFAULT 'Pending Approval';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_outward_items_movement_classification'
  ) THEN
    ALTER TABLE public.outward_gate_pass_items
      ADD CONSTRAINT chk_outward_items_movement_classification
      CHECK (movement_classification IN ('returnable', 'non_returnable'));
  END IF;
END $$;

-- Backfill expected_return_quantity for pre-existing returnable items
UPDATE public.outward_gate_pass_items
SET expected_return_quantity = quantity_outward
WHERE movement_classification = 'returnable' AND COALESCE(expected_return_quantity, 0) = 0;

-- 2. Inward Approval Columns & Asset Document Linkage
ALTER TABLE public.inward_gate_passes
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES public.profiles(id),
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approval_remarks TEXT;

ALTER TABLE public.asset_documents
  ADD COLUMN IF NOT EXISTS related_module TEXT,
  ADD COLUMN IF NOT EXISTS related_id UUID;

-- 3. Seed Lifecycle Asset Statuses & Non-Returnable Outward Purposes
INSERT INTO public.asset_statuses (code, name, description, is_active)
VALUES
  ('PND_DISP', 'Pending Disposal Approval', 'Awaiting administrative/management approval for permanent disposal or movement', TRUE),
  ('APP_DISP', 'Approved for Disposal', 'Approved for permanent disposal, sale, donation, or write-off; awaiting gate dispatch', TRUE),
  ('PERM_DISP', 'Permanently Dispatched', 'Physically dispatched outside hospital on a Non-Returnable gate pass', TRUE),
  ('DONATED', 'Donated', 'Permanently donated to an external institution with audit trail preserved', TRUE),
  ('SOLD', 'Sold', 'Permanently sold / auctioned with audit trail preserved', TRUE),
  ('WRITEOFF', 'Written Off', 'Written off from active clinical service with historical record preserved', TRUE)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.outward_purposes (code, name, requires_return, description, is_active)
VALUES
  ('CONSUMABLE', 'Consumable Supply', FALSE, 'Non-returnable consumable or cartridge supply/replacement', TRUE),
  ('PERM_TRF', 'Permanent Transfer', FALSE, 'Permanent external inter-hospital or partner transfer', TRUE),
  ('DONATION', 'Donation', FALSE, 'Charitable donation of hospital equipment or consumables', TRUE),
  ('SALE', 'Sale', FALSE, 'Sale or buyback of old equipment/scrap', TRUE),
  ('SCRAP', 'Scrap', FALSE, 'Permanent scrap movement after condemnation', TRUE),
  ('DISPOSAL', 'Disposal', FALSE, 'Bio-medical or e-waste permanent disposal', TRUE),
  ('WRITEOFF', 'Write-off', FALSE, 'Asset write-off and permanent removal', TRUE),
  ('REPL_EXCH', 'Replacement Exchange', FALSE, 'Non-returnable old unit surrendered in vendor exchange', TRUE),
  ('PERM_EXT', 'Permanent External Movement', FALSE, 'Other permanent non-returnable movement', TRUE)
ON CONFLICT (code) DO NOTHING;

-- 4. Update Self-Approval Trigger to Support Inward Gate Passes
CREATE OR REPLACE FUNCTION public.fn_prevent_self_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_requester UUID;
BEGIN
  IF NEW.decision IN ('Approved', 'Rejected') AND NEW.approver_id IS NOT NULL THEN
    IF NEW.module = 'outward_gate_passes' THEN
      SELECT requested_by INTO v_requester FROM public.outward_gate_passes WHERE id = NEW.record_id;
    ELSIF NEW.module = 'inward_gate_passes' THEN
      SELECT received_by INTO v_requester FROM public.inward_gate_passes WHERE id = NEW.record_id;
    ELSIF NEW.module = 'repair_requests' THEN
      SELECT reported_by INTO v_requester FROM public.repair_requests WHERE id = NEW.record_id;
    ELSIF NEW.module = 'asset_transfers' THEN
      SELECT requested_by INTO v_requester FROM public.asset_transfers WHERE id = NEW.record_id;
    END IF;

    IF v_requester = NEW.approver_id THEN
      RAISE EXCEPTION 'Self-approval is strictly prohibited by hospital compliance policy.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 5. Update Partial Return Reconciliation Trigger (Strictly Returnable Items Only)
CREATE OR REPLACE FUNCTION public.fn_reconcile_inward_item_row(p_inward_item public.inward_gate_pass_items)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_outward_qty NUMERIC(12,2);
  v_already_returned NUMERIC(12,2);
  v_outward_pass_id UUID;
  v_classification TEXT;
  v_total_returnable NUMERIC(12,2);
  v_total_returned NUMERIC(12,2);
  v_expected_return DATE;
BEGIN
  IF p_inward_item.outward_item_id IS NULL THEN
    RETURN;
  END IF;

  SELECT quantity_outward, quantity_returned, outward_pass_id, COALESCE(movement_classification, 'returnable')
  INTO v_outward_qty, v_already_returned, v_outward_pass_id, v_classification
  FROM public.outward_gate_pass_items
  WHERE id = p_inward_item.outward_item_id
  FOR UPDATE;

  IF v_classification = 'non_returnable' THEN
    RAISE EXCEPTION 'Non-returnable outward items cannot be processed through Return Reconciliation.';
  END IF;

  IF p_inward_item.quantity_accepted > 0 THEN
    IF (v_already_returned + p_inward_item.quantity_accepted) > v_outward_qty THEN
      RAISE EXCEPTION 'Accepted return quantity (%) exceeds pending outward balance (%).',
        p_inward_item.quantity_accepted, (v_outward_qty - v_already_returned);
    END IF;

    UPDATE public.outward_gate_pass_items
    SET quantity_returned = quantity_returned + p_inward_item.quantity_accepted
    WHERE id = p_inward_item.outward_item_id;

    SELECT
      COALESCE(SUM(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' THEN quantity_outward ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' THEN quantity_returned ELSE 0 END), 0)
    INTO v_total_returnable, v_total_returned
    FROM public.outward_gate_pass_items
    WHERE outward_pass_id = v_outward_pass_id;

    SELECT COALESCE(
      MIN(CASE WHEN COALESCE(movement_classification, 'returnable') = 'returnable' AND (quantity_outward - quantity_returned) > 0 THEN expected_return_date ELSE NULL END),
      (SELECT expected_return_date FROM public.outward_gate_passes WHERE id = v_outward_pass_id)
    )
    INTO v_expected_return
    FROM public.outward_gate_pass_items
    WHERE outward_pass_id = v_outward_pass_id;

    UPDATE public.outward_gate_passes
    SET return_status = CASE
      WHEN v_total_returnable = 0 THEN 'Non-Returnable'
      WHEN v_total_returned >= v_total_returnable THEN 'Fully Returned'
      WHEN v_expected_return IS NOT NULL AND v_expected_return < CURRENT_DATE THEN 'Overdue'
      WHEN v_total_returned > 0 THEN 'Partially Returned'
      ELSE return_status
    END,
    updated_at = NOW()
    WHERE id = v_outward_pass_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_reconcile_inward_return()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_pass_status TEXT;
BEGIN
  IF NEW.outward_item_id IS NOT NULL THEN
    SELECT approval_status INTO v_pass_status FROM public.inward_gate_passes WHERE id = NEW.inward_pass_id;
    IF COALESCE(v_pass_status, 'Verified & Accepted') IN ('Verified & Accepted', 'Approved') THEN
      PERFORM public.fn_reconcile_inward_item_row(NEW);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_reconcile_inward_on_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_item public.inward_gate_pass_items%ROWTYPE;
BEGIN
  IF OLD.approval_status IN ('Pending Approval', 'In Review')
     AND NEW.approval_status IN ('Verified & Accepted', 'Approved') THEN
    FOR v_item IN
      SELECT * FROM public.inward_gate_pass_items WHERE inward_pass_id = NEW.id AND outward_item_id IS NOT NULL
    LOOP
      PERFORM public.fn_reconcile_inward_item_row(v_item);
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reconcile_inward_on_approval ON public.inward_gate_passes;
CREATE TRIGGER trg_reconcile_inward_on_approval
  AFTER UPDATE OF approval_status ON public.inward_gate_passes
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_reconcile_inward_on_approval();

-- 6. Reporting & Operational Views (Returnable vs Non-Returnable Segregation)
CREATE OR REPLACE VIEW public.v_returnable_outward_items AS
SELECT
  oi.*,
  ogp.pass_number,
  ogp.request_number,
  ogp.outward_date,
  ogp.requesting_department_id,
  ogp.requested_by,
  COALESCE(oi.vendor_id, ogp.vendor_id) AS effective_vendor_id,
  COALESCE(oi.destination_name, ogp.destination_name) AS effective_destination,
  COALESCE(oi.expected_return_date, ogp.expected_return_date) AS effective_expected_return_date,
  ogp.approval_status,
  ogp.return_status,
  ogp.actual_outward_at
FROM public.outward_gate_pass_items oi
JOIN public.outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
WHERE COALESCE(oi.movement_classification, 'returnable') = 'returnable';

CREATE OR REPLACE VIEW public.v_non_returnable_outward_items AS
SELECT
  oi.*,
  ogp.pass_number,
  ogp.request_number,
  ogp.outward_date,
  ogp.requesting_department_id,
  ogp.requested_by,
  COALESCE(oi.vendor_id, ogp.vendor_id) AS effective_vendor_id,
  COALESCE(oi.destination_name, ogp.destination_name) AS effective_destination,
  ogp.approval_status,
  ogp.security_verified_at,
  ogp.actual_outward_at
FROM public.outward_gate_pass_items oi
JOIN public.outward_gate_passes ogp ON ogp.id = oi.outward_pass_id
WHERE oi.movement_classification = 'non_returnable';

CREATE OR REPLACE VIEW public.v_pending_returnable_items AS
SELECT *
FROM public.v_returnable_outward_items
WHERE approval_status = 'Approved & Dispatched'
  AND (quantity_outward - quantity_returned) > 0;

CREATE OR REPLACE VIEW public.v_overdue_returnable_items AS
SELECT *
FROM public.v_pending_returnable_items
WHERE effective_expected_return_date IS NOT NULL
  AND effective_expected_return_date < CURRENT_DATE;

CREATE OR REPLACE VIEW public.v_dispatched_non_returnable_items AS
SELECT *
FROM public.v_non_returnable_outward_items
WHERE approval_status = 'Approved & Dispatched';

-- 7. SMTP Email Integration Tables
CREATE TABLE IF NOT EXISTS public.smtp_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL DEFAULT 'smtp',
  host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 587,
  secure_mode TEXT NOT NULL DEFAULT 'TLS' CHECK (secure_mode IN ('SSL', 'TLS', 'STARTTLS', 'NONE')),
  username TEXT NOT NULL DEFAULT '',
  encrypted_password TEXT,
  encryption_iv TEXT,
  encryption_tag TEXT,
  from_email TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT 'HAM-GPMS — Haria L G Rotary Hospital',
  reply_to_email TEXT,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  last_tested_at TIMESTAMPTZ,
  last_test_status TEXT,
  last_test_error TEXT,
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_notification_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key TEXT UNIQUE NOT NULL,
  event_name TEXT NOT NULL,
  event_description TEXT,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  recipient_roles JSONB NOT NULL DEFAULT '[]'::jsonb,
  recipient_emails TEXT DEFAULT '',
  notify_requester BOOLEAN NOT NULL DEFAULT TRUE,
  notify_department_hod BOOLEAN NOT NULL DEFAULT TRUE,
  notify_biomedical BOOLEAN NOT NULL DEFAULT FALSE,
  notify_it BOOLEAN NOT NULL DEFAULT FALSE,
  notify_admin BOOLEAN NOT NULL DEFAULT FALSE,
  notify_security BOOLEAN NOT NULL DEFAULT FALSE,
  notify_accounts BOOLEAN NOT NULL DEFAULT FALSE,
  notify_vendor BOOLEAN NOT NULL DEFAULT FALSE,
  reminder_days_before INTEGER NOT NULL DEFAULT 2,
  overdue_escalation_days INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  template_key TEXT UNIQUE NOT NULL,
  event_key TEXT NOT NULL,
  template_name TEXT NOT NULL,
  subject_template TEXT NOT NULL,
  body_html_template TEXT NOT NULL,
  body_text_template TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key TEXT,
  event_key TEXT NOT NULL,
  related_module TEXT,
  related_id UUID,
  recipient_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
  cc_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
  subject TEXT NOT NULL,
  body_html TEXT NOT NULL,
  body_text TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Processing', 'Sent', 'Failed')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  locked_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.email_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_id UUID REFERENCES public.email_queue(id) ON DELETE SET NULL,
  event_key TEXT NOT NULL,
  related_module TEXT,
  related_id UUID,
  recipient_emails JSONB NOT NULL DEFAULT '[]'::jsonb,
  subject TEXT NOT NULL,
  smtp_host TEXT,
  smtp_port INTEGER,
  status TEXT NOT NULL CHECK (status IN ('Accepted', 'Failed', 'Test')),
  smtp_message_id TEXT,
  smtp_response TEXT,
  accepted_recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
  rejected_recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
  error_message TEXT,
  attempt_number INTEGER NOT NULL DEFAULT 1,
  triggered_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Performance Indexes
CREATE INDEX IF NOT EXISTS idx_outward_items_classification
  ON public.outward_gate_pass_items(movement_classification, outward_pass_id);
CREATE INDEX IF NOT EXISTS idx_outward_items_nonret_purpose
  ON public.outward_gate_pass_items(non_returnable_purpose)
  WHERE movement_classification = 'non_returnable';
CREATE INDEX IF NOT EXISTS idx_outward_items_expected_return
  ON public.outward_gate_pass_items(expected_return_date)
  WHERE movement_classification = 'returnable';
CREATE INDEX IF NOT EXISTS idx_email_queue_status_retry
  ON public.email_queue(status, next_retry_at);
CREATE INDEX IF NOT EXISTS idx_email_queue_dedupe
  ON public.email_queue(dedupe_key)
  WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_logs_created_desc
  ON public.email_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_logs_event_key
  ON public.email_logs(event_key, created_at DESC);

-- 9. Row Level Security on SMTP & Email Tables (Super Admin Restricted)
ALTER TABLE public.smtp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_notification_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['smtp_settings', 'email_notification_rules', 'email_templates', 'email_queue', 'email_logs']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Super Admin full access on %s" ON public.%I;', t, t);
    EXECUTE format(
      'CREATE POLICY "Super Admin full access on %s" ON public.%I FOR ALL TO authenticated USING (public.current_user_role() = ''Super Administrator'') WITH CHECK (public.current_user_role() = ''Super Administrator'');',
      t, t
    );
  END LOOP;
END $$;
