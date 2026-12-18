-- ============================================================================
-- DATABASE-02 (2026-12 self-audit), card half: bring the committed schema up to the current card
-- callers (lib/org/bufferRefill.ts, lib/org/bufferMonitor.ts, lib/org/requireActiveCaller.ts,
-- app/api/orgs/[id]/cards/bridge/onboard/route.ts).
--
-- The callers were written against migrations that only ever existed in an uncommitted WIP snapshot
-- (fence_card_refill_leases, atomic_card_refill_attempt_claim, org_card_funding_source,
-- restrict_card_rpc_execution). This file re-expresses that contract in one committed migration:
--
--   1. orgs.card_funding_vault_address / card_funding_chain_id (read by every refill/sync caller),
--      set together or not at all.
--   2. A trigger refusing a funding-source change while any refill attempt for the org is pending or
--      submitted (bufferRefill.ts relies on it after its post-claim re-read).
--   3. card_spend_buffers.refill_lease_token: a per-attempt token fencing lease release.
--   4. begin_card_refill(p_org_card_id, p_amount, p_now_secs, p_lease_token, p_refill_id,
--      p_member_wallet, p_trigger) -> jsonb: locks org then buffer row, enforces breaker / unresolved
--      attempt / TTL / rate cap, claims the lease, and inserts the durable 'pending'
--      card_buffer_refills row in the same transaction.
--   5. end_card_refill(p_org_card_id, p_lease_token, p_refund) -> boolean: releases and refunds only
--      when the caller still owns the lease.
--   6. Obsolete unfenced overloads dropped; every card RPC EXECUTE restricted to service_role.
--
-- No behavior change for anything not listed. Must be applied to Supabase by the owner.
-- ============================================================================

-- ── 1. Card funding source ────────────────────────────────────────────────────
ALTER TABLE public.orgs
  ADD COLUMN IF NOT EXISTS card_funding_vault_address text,
  ADD COLUMN IF NOT EXISTS card_funding_chain_id integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.orgs'::regclass AND conname = 'orgs_card_funding_source_pair_chk'
  ) THEN
    ALTER TABLE public.orgs
      ADD CONSTRAINT orgs_card_funding_source_pair_chk
      CHECK ((card_funding_vault_address IS NULL) = (card_funding_chain_id IS NULL));
  END IF;
END;
$$;

COMMENT ON COLUMN public.orgs.card_funding_vault_address IS
  'Operator-configured single-asset vault funding card refills; intentionally separate from the Treasury vault. Unset by default (refill fails closed).';
COMMENT ON COLUMN public.orgs.card_funding_chain_id IS
  'Chain of card_funding_vault_address. Set together with the address or not at all.';

-- ── 2. Source-change protection ───────────────────────────────────────────────
-- Invoker rights (no definer bypass). begin_card_refill locks the org row before inserting its
-- pending attempt, and an UPDATE of orgs takes the same row lock before this trigger runs, so either
-- the source change commits first (and the refill's post-claim re-read sees it) or the trigger sees
-- the pending attempt and refuses.
CREATE OR REPLACE FUNCTION public.guard_card_funding_source_change()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF (NEW.card_funding_vault_address IS DISTINCT FROM OLD.card_funding_vault_address)
     OR (NEW.card_funding_chain_id IS DISTINCT FROM OLD.card_funding_chain_id) THEN
    IF EXISTS (
      SELECT 1
        FROM public.org_cards c
        JOIN public.card_buffer_refills r ON r.org_card_id = c.id
       WHERE c.org_id = OLD.id AND r.status IN ('pending', 'submitted')
    ) THEN
      RAISE EXCEPTION 'cannot change card funding source while refill attempts are unresolved'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS orgs_guard_card_funding_source_change ON public.orgs;
CREATE TRIGGER orgs_guard_card_funding_source_change
  BEFORE UPDATE OF card_funding_vault_address, card_funding_chain_id ON public.orgs
  FOR EACH ROW EXECUTE FUNCTION public.guard_card_funding_source_change();

-- ── 3. Lease token ────────────────────────────────────────────────────────────
ALTER TABLE public.card_spend_buffers
  ADD COLUMN IF NOT EXISTS refill_lease_token uuid;

COMMENT ON COLUMN public.card_spend_buffers.refill_lease_token IS
  'Token of the attempt holding the refill lease; only that attempt may release it or refund rate-window room.';

-- ── 4/5. Refill RPCs ──────────────────────────────────────────────────────────
-- Drop every historical and any dashboard-applied signature first: CREATE OR REPLACE cannot change
-- a return type or parameter names, and a surviving overload would be a second, unfenced lock path.
DROP FUNCTION IF EXISTS public.begin_card_refill(uuid, numeric, bigint);
DROP FUNCTION IF EXISTS public.begin_card_refill(uuid, numeric, bigint, uuid);
DROP FUNCTION IF EXISTS public.begin_card_refill(uuid, numeric, bigint, uuid, text, text, text);
DROP FUNCTION IF EXISTS public.end_card_refill(uuid);
DROP FUNCTION IF EXISTS public.end_card_refill(uuid, numeric);
DROP FUNCTION IF EXISTS public.end_card_refill(uuid, uuid, numeric);

-- Returns {"status": ..., "allowed": "<atomic>"}; status ∈ ok | invalid_attempt | no_buffer |
-- in_flight | breaker | nothing | rate_capped. On 'ok' the lease is held by p_lease_token, the window
-- advanced by `allowed`, and a 'pending' card_buffer_refills row exists for p_refill_id. A failure of
-- that insert (e.g. duplicate refill id) rolls back the claim and window reservation too.
CREATE FUNCTION public.begin_card_refill(
  p_org_card_id   uuid,
  p_amount        numeric,
  p_now_secs      bigint,
  p_lease_token   uuid,
  p_refill_id     text,
  p_member_wallet text,
  p_trigger       text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  r          public.card_spend_buffers%ROWTYPE;
  v_org_id   uuid;
  v_start    bigint;
  v_refilled numeric;
  v_room     numeric;
  v_allowed  numeric;
BEGIN
  IF p_org_card_id IS NULL OR p_amount IS NULL OR p_now_secs IS NULL
     OR p_lease_token IS NULL OR p_refill_id IS NULL OR p_member_wallet IS NULL OR p_trigger IS NULL
     OR p_refill_id !~ '^0x[0-9a-fA-F]{64}$'
     OR p_trigger NOT IN ('reactive', 'cron', 'manual') THEN
    RETURN jsonb_build_object('status', 'invalid_attempt', 'allowed', '0');
  END IF;

  -- Lock order: org row, then buffer row (matches the source-change trigger's org-row lock).
  SELECT c.org_id INTO v_org_id FROM public.org_cards c WHERE c.id = p_org_card_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_buffer', 'allowed', '0'); END IF;
  PERFORM 1 FROM public.orgs o WHERE o.id = v_org_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_buffer', 'allowed', '0'); END IF;

  SELECT * INTO r FROM public.card_spend_buffers WHERE org_card_id = p_org_card_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status', 'no_buffer', 'allowed', '0'); END IF;

  -- Serialized by the buffer-row lock: rejects a worker that passed the caller's earlier
  -- unresolved-attempt read before another attempt was inserted.
  IF EXISTS (
    SELECT 1 FROM public.card_buffer_refills
     WHERE org_card_id = p_org_card_id AND status IN ('pending', 'submitted')
  ) THEN
    RETURN jsonb_build_object('status', 'in_flight', 'allowed', '0');
  END IF;
  IF r.breaker_open THEN RETURN jsonb_build_object('status', 'breaker', 'allowed', '0'); END IF;
  IF r.refill_in_progress_at IS NOT NULL AND r.refill_in_progress_at > now() - interval '300 seconds' THEN
    RETURN jsonb_build_object('status', 'in_flight', 'allowed', '0');
  END IF;
  IF p_amount <= 0 THEN RETURN jsonb_build_object('status', 'nothing', 'allowed', '0'); END IF;

  IF r.refill_window_secs > 0 AND (p_now_secs - r.refill_window_start_secs) >= r.refill_window_secs THEN
    v_start := p_now_secs; v_refilled := 0;
  ELSE
    v_start := r.refill_window_start_secs; v_refilled := r.refilled_in_window_atomic;
  END IF;

  IF r.refill_rate_cap_atomic <= 0 THEN
    v_allowed := p_amount;
  ELSE
    v_room := r.refill_rate_cap_atomic - v_refilled;
    IF v_room <= 0 THEN
      UPDATE public.card_spend_buffers
         SET refill_window_start_secs = v_start, refilled_in_window_atomic = v_refilled, updated_at = now()
       WHERE org_card_id = p_org_card_id;
      RETURN jsonb_build_object('status', 'rate_capped', 'allowed', '0');
    END IF;
    v_allowed := LEAST(p_amount, v_room);
  END IF;

  UPDATE public.card_spend_buffers
     SET refill_window_start_secs = v_start,
         refilled_in_window_atomic = v_refilled + v_allowed,
         refill_in_progress_at = now(),
         refill_lease_token = p_lease_token,
         updated_at = now()
   WHERE org_card_id = p_org_card_id;

  INSERT INTO public.card_buffer_refills (org_card_id, member_wallet, refill_id, amount_atomic, status, trigger)
  VALUES (p_org_card_id, p_member_wallet, p_refill_id, v_allowed, 'pending', p_trigger);

  RETURN jsonb_build_object('status', 'ok', 'allowed', v_allowed::text);
END;
$$;

-- Returns true only when p_lease_token still owns the lease; an expired worker whose lease was
-- re-claimed gets false and changes nothing (no release, no refund).
CREATE FUNCTION public.end_card_refill(
  p_org_card_id uuid,
  p_lease_token uuid,
  p_refund      numeric DEFAULT 0
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF p_org_card_id IS NULL OR p_lease_token IS NULL THEN RETURN false; END IF;
  UPDATE public.card_spend_buffers
     SET refill_in_progress_at = NULL,
         refill_lease_token = NULL,
         refilled_in_window_atomic = GREATEST(0, refilled_in_window_atomic - GREATEST(0, COALESCE(p_refund, 0))),
         updated_at = now()
   WHERE org_card_id = p_org_card_id
     AND refill_lease_token = p_lease_token;
  RETURN FOUND;
END;
$$;

-- ── 6. Explicit RPC / table privileges ────────────────────────────────────────
-- PostgreSQL grants EXECUTE to PUBLIC on new functions. These are server-side lock/accounting
-- operations called only by the service-role client; browser roles must not claim or clear locks.
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.begin_card_refill(uuid, numeric, bigint, uuid, text, text, text)',
    'public.end_card_refill(uuid, uuid, numeric)',
    'public.begin_card_onboard(uuid, integer)',
    'public.end_card_onboard(uuid)',
    'public.reconcile_card_reservations(uuid, timestamptz)',
    'public.reserve_card_buffer(uuid, numeric)',
    'public.release_card_buffer(uuid, numeric)',
    'public.guard_card_funding_source_change()'
  ] LOOP
    IF to_regprocedure(fn) IS NOT NULL THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
      IF fn <> 'public.guard_card_funding_source_change()' THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
      END IF;
    END IF;
  END LOOP;
END;
$$;

-- Supabase projects created after the Data API default-grant change do not give service_role table
-- access automatically. The refill worker and these invoker RPCs need exactly this access.
GRANT SELECT, UPDATE ON TABLE public.orgs TO service_role;
GRANT SELECT ON TABLE public.org_cards TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.card_spend_buffers TO service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.card_buffer_refills TO service_role;
