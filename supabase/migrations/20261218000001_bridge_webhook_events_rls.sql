-- ============================================================================
-- DATABASE-01 (2026-12 self-audit): deny-all RLS for the Bridge webhook replay ledger.
--
-- bridge_webhook_events (20260827000002) was created after the 2026-08-19 RLS backfill and never
-- received RLS or grant restrictions. Under Supabase's default public-schema grants, the anon key
-- could read event IDs and insert/update/delete rows. A pre-inserted ID makes the webhook route
-- (app/api/cards/bridge/webhook/route.ts) acknowledge a legitimate delivery as a replay and skip
-- reconciliation; a deleted ID removes the duplicate-delivery barrier.
--
-- The only caller is that server route, on the service-role client (BYPASSRLS). It INSERTs the
-- event id and relies on unique violation 23505; nothing else reads the table. Deny-all model,
-- matching 20260819000001: RLS on with no policies, and explicit revokes as defense in depth.
-- Idempotent: re-running enable/revoke/grant is a no-op.
-- ============================================================================

ALTER TABLE public.bridge_webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.bridge_webhook_events FROM PUBLIC, anon, authenticated;

-- Keep the server webhook working on projects without Supabase's default service_role grants.
GRANT SELECT, INSERT ON TABLE public.bridge_webhook_events TO service_role;
