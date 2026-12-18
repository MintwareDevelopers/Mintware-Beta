-- ============================================================================
-- OFFCHAIN-MONEY-07 (2026-12 self-audit): atomic cumulative daily cap for treasury pay.
--
-- app/api/orgs/[id]/pay previously read today's spend (lib/treasury/spendLog.ts#spentTodayAtomic),
-- checked the cap in the app, then inserted the legs — two concurrent pays could both pass the check
-- and together exceed the cap. This function does the check and the insert in ONE transaction under
-- a per-org advisory lock, so concurrent pays for the same org serialize and the second one sees the
-- first one's rows.
--
--   record_treasury_spend_within_cap(p_org_id, p_initiated_by, p_cap_atomic, p_rows) -> jsonb
--     p_cap_atomic NULL = uncapped (owner); 0 = never. p_rows = jsonb array of the exact
--     treasury_spend_events columns lib/treasury/spendLog.ts#toDbRow writes; every row must carry the
--     same org_id / initiated_by as the arguments.
--     Returns {"ok":true,"ids":[...],"spent_today":"<atomic>"} or
--             {"ok":false,"reason":"over_cap","spent_today":"<atomic>"} (nothing inserted).
--
-- Today = the current UTC day, non-failed rows for (org, initiated_by) — identical to the old read.
-- SECURITY INVOKER (service_role bypasses the deny-all RLS); EXECUTE restricted to service_role.
-- Must be applied to Supabase by the owner; until it is, the pay route refuses (fails closed).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.record_treasury_spend_within_cap(
  p_org_id       uuid,
  p_initiated_by text,
  p_cap_atomic   numeric,
  p_rows         jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_member    text := lower(p_initiated_by);
  v_day_start timestamptz := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_spent     numeric;
  v_request   numeric;
  v_ids       jsonb;
BEGIN
  IF p_org_id IS NULL OR v_member IS NULL OR v_member = '' THEN
    RAISE EXCEPTION 'org and initiator are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'p_rows must be a non-empty array' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_cap_atomic IS NOT NULL AND p_cap_atomic < 0 THEN
    RAISE EXCEPTION 'cap must be >= 0' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) r
     WHERE (r->>'org_id') IS DISTINCT FROM p_org_id::text
        OR lower(r->>'initiated_by') IS DISTINCT FROM v_member
        OR coalesce(r->>'amount_atomic_usdc', '') !~ '^[0-9]+$'
        OR (r->>'amount_atomic_usdc')::numeric <= 0
  ) THEN
    RAISE EXCEPTION 'every row must match the org/initiator and carry a positive atomic amount'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Serialize every capped/uncapped pay for this org (transaction-scoped; released on commit).
  PERFORM pg_advisory_xact_lock(hashtext('treasury_spend_cap'), hashtext(p_org_id::text));

  SELECT coalesce(sum(CASE WHEN e.amount_atomic_usdc ~ '^[0-9]+$' THEN e.amount_atomic_usdc::numeric ELSE 0 END), 0)
    INTO v_spent
    FROM public.treasury_spend_events e
   WHERE e.org_id = p_org_id
     AND e.initiated_by = v_member
     AND e.status <> 'failed'
     AND e.created_at >= v_day_start;

  SELECT sum((r->>'amount_atomic_usdc')::numeric) INTO v_request FROM jsonb_array_elements(p_rows) r;

  IF p_cap_atomic IS NOT NULL AND (p_cap_atomic = 0 OR v_spent + v_request > p_cap_atomic) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'over_cap', 'spent_today', v_spent::text);
  END IF;

  WITH ins AS (
    INSERT INTO public.treasury_spend_events (
      org_id, spend_type, provider, provider_event_ref, batch_id, initiated_by, initiator_role,
      from_wallet, to_wallet, amount_atomic_usdc, asset, chain_id, category, memo, status, settled, settle_tx
    )
    SELECT p_org_id, x.spend_type, x.provider, x.provider_event_ref, x.batch_id, v_member, x.initiator_role,
           x.from_wallet, x.to_wallet, x.amount_atomic_usdc, coalesce(x.asset, 'USDC'), x.chain_id, x.category,
           x.memo, coalesce(x.status, 'recorded'), coalesce(x.settled, false), x.settle_tx
      FROM ROWS FROM (jsonb_to_recordset(p_rows) AS (
        spend_type text, provider text, provider_event_ref text, batch_id text, initiator_role text,
        from_wallet text, to_wallet text, amount_atomic_usdc text, asset text, chain_id integer,
        category text, memo text, status text, settled boolean, settle_tx text
      )) WITH ORDINALITY AS x(
        spend_type, provider, provider_event_ref, batch_id, initiator_role, from_wallet, to_wallet,
        amount_atomic_usdc, asset, chain_id, category, memo, status, settled, settle_tx, ord
      )
     ORDER BY x.ord
    RETURNING id
  )
  SELECT coalesce(jsonb_agg(to_jsonb(ins.id)), '[]'::jsonb) INTO v_ids FROM ins;

  RETURN jsonb_build_object('ok', true, 'ids', v_ids, 'spent_today', v_spent::text);
END;
$$;

REVOKE ALL ON FUNCTION public.record_treasury_spend_within_cap(uuid, text, numeric, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_treasury_spend_within_cap(uuid, text, numeric, jsonb) TO service_role;
