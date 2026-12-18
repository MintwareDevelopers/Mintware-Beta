-- ============================================================================
-- DATABASE-02 (2026-12 self-audit), agent half: ERC-8004 metadata columns on ai_agent_profiles.
--
-- app/api/(web3)/agents/register/route.ts always upserts metadata_url and optionally agent_name,
-- agent_description, x402_support, operational_status, services. app/api/(web3)/agents/[address]
-- and .../erc8004-metadata read them back. The committed table (20260325000001) has only address,
-- erc8004_token_id, registered_at, last_seen_at, so registration fails with 42703.
--
-- Types follow the caller: text strings, a boolean flag, and a JSON array of
-- { name, endpoint, version? } service objects. All nullable with no default; the read routes already
-- apply fallbacks for null. Length/enum limits are enforced by the route (validated before signing),
-- so no CHECK constraints are added here (a dashboard-applied column with other data must not make
-- this migration fail). Additive and idempotent.
-- ============================================================================

ALTER TABLE public.ai_agent_profiles
  ADD COLUMN IF NOT EXISTS agent_name         text,
  ADD COLUMN IF NOT EXISTS agent_description  text,
  ADD COLUMN IF NOT EXISTS x402_support       boolean,
  ADD COLUMN IF NOT EXISTS operational_status text,
  ADD COLUMN IF NOT EXISTS services           jsonb,
  ADD COLUMN IF NOT EXISTS metadata_url       text;

COMMENT ON COLUMN public.ai_agent_profiles.metadata_url IS
  'ERC-8004 tokenURI-style metadata endpoint for this agent (set by /api/agents/register).';
COMMENT ON COLUMN public.ai_agent_profiles.services IS
  'JSON array of { name, endpoint, version? } advertised services (max 20, enforced by the route).';
