-- ============================================================================
-- HARIA L G ROTARY HOSPITAL — HAM-GPMS
-- Migration 004: Vercel Serverless & Runtime Alignment Additions
-- Run after 001_schema.sql, 002_functions_and_rls.sql, 003_seed.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.login_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  username TEXT NOT NULL,
  status TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.login_history ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE tablename = 'login_history' AND policyname = 'Authenticated users read login history'
  ) THEN
    CREATE POLICY "Authenticated users read login history"
    ON public.login_history FOR SELECT TO authenticated USING (true);
  END IF;
END $$;

ALTER TABLE public.employee_statuses ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.rejection_reasons ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.cancellation_reasons ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.document_types ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.transport_types ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.measurement_units ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.notification_types ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.approval_statuses ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.buildings ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.floors ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE public.rooms ADD COLUMN IF NOT EXISTS description TEXT;

ALTER TABLE public.asset_documents ADD COLUMN IF NOT EXISTS related_module TEXT;
ALTER TABLE public.asset_documents ADD COLUMN IF NOT EXISTS related_id TEXT;
ALTER TABLE public.outward_gate_passes ADD COLUMN IF NOT EXISTS current_approval_step INTEGER NOT NULL DEFAULT 1;
