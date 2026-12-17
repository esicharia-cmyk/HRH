-- ============================================================================
-- HARIA L G ROTARY HOSPITAL — HAM-GPMS
-- Migration 002: Database Functions, Triggers & Row Level Security (RLS)
-- ============================================================================

-- 1. Safe Atomic Gate Pass / Document Number Generator
CREATE OR REPLACE FUNCTION public.generate_document_number(p_module TEXT, p_fy TEXT DEFAULT '2026-27')
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_prefix TEXT;
  v_seq BIGINT;
BEGIN
  UPDATE public.gate_pass_prefixes
  SET next_sequence = next_sequence + 1
  WHERE module = p_module
  RETURNING prefix, next_sequence - 1 INTO v_prefix, v_seq;

  IF NOT FOUND THEN
    v_prefix := UPPER(LEFT(p_module, 3));
    INSERT INTO public.gate_pass_prefixes(module, prefix, next_sequence)
    VALUES (p_module, v_prefix, 2);
    v_seq := 1;
  END IF;

  RETURN v_prefix || '/' || p_fy || '/' || LPAD(v_seq::TEXT, 5, '0');
END;
$$;

-- 2. Prevent Self-Approval Trigger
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

DROP TRIGGER IF EXISTS trg_prevent_self_approval ON public.approval_transactions;
CREATE TRIGGER trg_prevent_self_approval
BEFORE INSERT OR UPDATE ON public.approval_transactions
FOR EACH ROW EXECUTE FUNCTION public.fn_prevent_self_approval();

-- 3. Server-Side Partial Return Reconciliation Function
CREATE OR REPLACE FUNCTION public.fn_reconcile_inward_return()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_outward_qty NUMERIC(12,2);
  v_already_returned NUMERIC(12,2);
  v_outward_pass_id UUID;
  v_total_outward NUMERIC(12,2);
  v_total_returned NUMERIC(12,2);
  v_expected_return DATE;
BEGIN
  IF NEW.outward_item_id IS NOT NULL AND NEW.quantity_accepted > 0 THEN
    SELECT quantity_outward, quantity_returned, outward_pass_id
    INTO v_outward_qty, v_already_returned, v_outward_pass_id
    FROM public.outward_gate_pass_items
    WHERE id = NEW.outward_item_id
    FOR UPDATE;

    IF (v_already_returned + NEW.quantity_accepted) > v_outward_qty THEN
      RAISE EXCEPTION 'Accepted return quantity (%) exceeds pending outward balance (%).',
        NEW.quantity_accepted, (v_outward_qty - v_already_returned);
    END IF;

    UPDATE public.outward_gate_pass_items
    SET quantity_returned = quantity_returned + NEW.quantity_accepted
    WHERE id = NEW.outward_item_id;

    SELECT COALESCE(SUM(quantity_outward), 0), COALESCE(SUM(quantity_returned), 0)
    INTO v_total_outward, v_total_returned
    FROM public.outward_gate_pass_items
    WHERE outward_pass_id = v_outward_pass_id;

    SELECT expected_return_date INTO v_expected_return
    FROM public.outward_gate_passes WHERE id = v_outward_pass_id;

    UPDATE public.outward_gate_passes
    SET return_status = CASE
      WHEN v_total_returned >= v_total_outward THEN 'Fully Returned'
      WHEN v_expected_return IS NOT NULL AND v_expected_return < CURRENT_DATE THEN 'Overdue'
      WHEN v_total_returned > 0 THEN 'Partially Returned'
      ELSE return_status
    END,
    updated_at = NOW()
    WHERE id = v_outward_pass_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reconcile_inward_return ON public.inward_gate_pass_items;
CREATE TRIGGER trg_reconcile_inward_return
AFTER INSERT ON public.inward_gate_pass_items
FOR EACH ROW EXECUTE FUNCTION public.fn_reconcile_inward_return();

-- 4. Enable Row Level Security (RLS) on All Operational Tables
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vendors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.outward_gate_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inward_gate_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.repair_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.asset_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;

-- Helper Function to Get Current User Role
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT r.name
  FROM public.profiles p
  JOIN public.roles r ON r.id = p.role_id
  WHERE p.id = auth.uid();
$$;

-- RLS Policies
CREATE POLICY "Authenticated users can read active masters"
ON public.departments FOR SELECT TO authenticated USING (true);

CREATE POLICY "Super Admin manages departments"
ON public.departments FOR ALL TO authenticated
USING (public.current_user_role() = 'Super Administrator')
WITH CHECK (public.current_user_role() = 'Super Administrator');

CREATE POLICY "Authenticated users read assets"
ON public.assets FOR SELECT TO authenticated USING (true);

CREATE POLICY "Authorized staff create or edit assets"
ON public.assets FOR INSERT TO authenticated
WITH CHECK (public.current_user_role() IN (
  'Super Administrator', 'Hospital Administrator', 'IT Department',
  'Biomedical Department', 'Maintenance Department', 'Purchase Department',
  'Administration Department'
));

CREATE POLICY "Authenticated users read outward gate passes"
ON public.outward_gate_passes FOR SELECT TO authenticated USING (true);

CREATE POLICY "Authenticated users read inward gate passes"
ON public.inward_gate_passes FOR SELECT TO authenticated USING (true);

CREATE POLICY "Audit logs are append-only for authenticated users"
ON public.audit_logs FOR SELECT TO authenticated USING (true);

CREATE POLICY "No deletion of audit logs"
ON public.audit_logs FOR DELETE TO authenticated USING (false);
