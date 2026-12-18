-- ============================================================================
-- DATABASE-03 (2026-12 self-audit): ai_agent_leaderboard bypassed base-table deny-all RLS.
--
-- 20260325000001 created ai_agent_leaderboard as a plain view. A plain view runs with its OWNER's
-- privileges, so the deny-all RLS that 20260819000001 enabled on ai_agent_profiles / ai_agent_scores
-- did not apply through it and anon could read every row. Precedent: 20260908000003 (gateway views).
--
-- Fix: security_invoker = on — the view is evaluated with the CALLER's privileges, so base-table RLS
-- applies (anon/authenticated now see zero rows). Every reader is a server route on the service-role
-- client (app/api/(web3)/agents/leaderboard, agents/[address], agents/[address]/erc8004-metadata),
-- which bypasses RLS, so the public leaderboard API is unaffected. The view is not updatable, but write
-- privileges are revoked from the client roles anyway. SELECT stays granted so a direct PostgREST read
-- returns an empty result under RLS rather than an error; the service role keeps explicit SELECT on the
-- view and its base tables. Idempotent.
-- ============================================================================

ALTER VIEW IF EXISTS public.ai_agent_leaderboard SET (security_invoker = on);

REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.ai_agent_leaderboard FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.ai_agent_leaderboard TO service_role;
GRANT SELECT ON TABLE public.ai_agent_profiles, public.ai_agent_scores TO service_role;

COMMENT ON VIEW public.ai_agent_leaderboard IS
  'security_invoker: base-table deny-all RLS applies to client roles; read via the service-role API (self-audit 2026-12 DATABASE-03).';
