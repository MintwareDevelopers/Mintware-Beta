-- Private metadata only. No tokens, contracts, public routes or document uploads.
BEGIN;
CREATE TABLE public.agentic_asset_versions (
  tenant_id uuid NOT NULL REFERENCES public.orgs(id),
  asset_id text NOT NULL CHECK (length(asset_id) BETWEEN 1 AND 200),
  version integer NOT NULL CHECK (version > 0),
  authored_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL,
  PRIMARY KEY (tenant_id, asset_id, version),
  CHECK (payload->>'tenantId' = tenant_id::text AND payload->>'assetId' = asset_id
    AND (payload->>'version')::integer = version),
  CHECK (payload->>'status' IN ('draft', 'reviewed', 'published'))
);
-- Grants are provisioned by a database administrator, never by issuer membership.
CREATE TABLE public.agentic_asset_reviewers (
  tenant_id uuid NOT NULL REFERENCES public.orgs(id),
  wallet text NOT NULL CHECK (wallet ~ '^0x[0-9a-f]{40}$'),
  PRIMARY KEY (tenant_id, wallet)
);
ALTER TABLE public.agentic_asset_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_asset_reviewers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agentic_asset_versions, public.agentic_asset_reviewers FROM PUBLIC, anon, authenticated, service_role;

-- Service-only boundary. The server MUST derive p_actor from a fresh verified Privy
-- session. Never expose this RPC through a client-controlled service-role proxy.
-- Definer is intentional: service_role has no direct table privileges here.
CREATE FUNCTION public.agentic_asset_access(
  p_operation text, p_tenant uuid, p_asset text, p_version integer,
  p_actor text, p_payload jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  member boolean;
  reviewer boolean;
  record public.agentic_asset_versions%ROWTYPE;
  stamp jsonb;
  result jsonb;
BEGIN
  IF p_actor IS NULL OR p_actor !~ '^0x[0-9a-f]{40}$'
    OR p_tenant IS NULL OR p_asset IS NULL OR length(p_asset) NOT BETWEEN 1 AND 200
    OR p_version IS NULL OR p_version < 1 THEN
    RAISE EXCEPTION 'Asset access denied' USING ERRCODE = '42501';
  END IF;
  -- Serialize this asset before reading current grants: a waiter must see revocation.
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text || ':' || p_asset, 0));
  SELECT * INTO record FROM public.agentic_asset_versions v
    WHERE v.tenant_id = p_tenant AND v.asset_id = p_asset AND v.version = p_version FOR UPDATE;
  SELECT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id = p_tenant AND lower(o.owner_wallet) = p_actor)
    OR EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id = p_tenant
      AND lower(m.wallet) = p_actor AND m.status = 'active') INTO member;
  SELECT EXISTS (SELECT 1 FROM public.agentic_asset_reviewers r
    WHERE r.tenant_id = p_tenant AND r.wallet = p_actor) INTO reviewer;
  IF NOT member AND NOT reviewer THEN
    RAISE EXCEPTION 'Asset access denied' USING ERRCODE = '42501';
  END IF;

  IF p_operation = 'create' THEN
    IF NOT member THEN RAISE EXCEPTION 'Asset access denied' USING ERRCODE = '42501'; END IF;
    -- Expected next version is a compare-and-set, not a blind append on retry.
    IF p_version <> (SELECT coalesce(max(v.version), 0) + 1 FROM public.agentic_asset_versions v
      WHERE v.tenant_id = p_tenant AND v.asset_id = p_asset) THEN
      RAISE EXCEPTION 'Asset version conflict' USING ERRCODE = '40001';
    END IF;
    IF p_payload IS NULL OR (p_payload->>'tenantId') IS DISTINCT FROM p_tenant::text
      OR (p_payload->>'assetId') IS DISTINCT FROM p_asset
      OR (p_payload->>'version')::integer IS DISTINCT FROM p_version
      OR (p_payload->>'status') IS DISTINCT FROM 'draft'
      OR p_payload->'review' IS DISTINCT FROM 'null'::jsonb
      OR jsonb_typeof(p_payload->'evidence') IS DISTINCT FROM 'array'
      OR jsonb_array_length(p_payload->'evidence') = 0
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_payload->'evidence') e WHERE e->'review' IS DISTINCT FROM 'null'::jsonb) THEN
      RAISE EXCEPTION 'Invalid draft';
    END IF;
    INSERT INTO public.agentic_asset_versions(tenant_id, asset_id, version, authored_by, payload)
      VALUES (p_tenant, p_asset, p_version, p_actor, p_payload);
    RETURN p_payload;
  END IF;

  IF record.version IS NULL THEN RETURN NULL; END IF;
  IF p_operation = 'read' THEN RETURN record.payload; END IF;
  IF NOT reviewer OR record.authored_by = p_actor THEN
    RAISE EXCEPTION 'Asset access denied' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(record.payload->'evidence') e
    WHERE (e->>'observedAt')::timestamptz > clock_timestamp()
      OR (e->>'expiresAt')::timestamptz <= clock_timestamp()) THEN
    RAISE EXCEPTION 'Evidence is not current';
  END IF;
  IF p_operation = 'review' AND record.payload->>'status' = 'draft'
    AND record.payload->>'instrument' <> 'unknown' THEN
    stamp := jsonb_build_object('reviewerId', p_actor, 'reviewedAt', clock_timestamp());
    result := record.payload || jsonb_build_object('status', 'reviewed', 'review', stamp,
      'evidence', (SELECT jsonb_agg(e || jsonb_build_object('review', stamp))
        FROM jsonb_array_elements(record.payload->'evidence') e));
  ELSIF p_operation = 'publish' AND record.payload->>'status' = 'reviewed'
    AND record.payload->'review'->>'reviewerId' = p_actor THEN
    result := record.payload || '{"status":"published"}'::jsonb;
  ELSE
    RAISE EXCEPTION 'Invalid asset transition';
  END IF;
  UPDATE public.agentic_asset_versions SET payload = result
    WHERE tenant_id = p_tenant AND asset_id = p_asset AND version = p_version;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.agentic_asset_access(text, uuid, text, integer, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agentic_asset_access(text, uuid, text, integer, text, jsonb) TO service_role;
COMMIT;
