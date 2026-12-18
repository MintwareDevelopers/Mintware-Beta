-- ============================================================================
-- OFFCHAIN-MONEY-10 (2026-12 self-audit): let the Bridge webhook release an event id for retry.
--
-- app/api/cards/bridge/webhook/route.ts records the event id BEFORE processing (the unique key still
-- refuses concurrent duplicate deliveries). When processing then fails transiently (DB/RPC read
-- error, signer unavailable, a dependency throwing), the route now DELETEs that id and answers 503 so
-- Bridge redelivers; previously the id stayed recorded and the redelivery was swallowed as a replay.
--
-- 20261218000001 granted service_role only SELECT, INSERT. On projects without Supabase's default
-- service_role grants the release DELETE would fail, so grant it explicitly. anon/authenticated stay
-- fully revoked (deny-all RLS unchanged). Idempotent.
-- ============================================================================

GRANT DELETE ON TABLE public.bridge_webhook_events TO service_role;
