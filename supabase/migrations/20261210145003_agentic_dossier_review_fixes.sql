BEGIN;
-- Preserve the reviewed validator, adding only explicit unknown pricing metadata.
ALTER FUNCTION public.agentic_dossier_result_valid(jsonb) RENAME TO agentic_dossier_result_valid_v1;
CREATE FUNCTION public.agentic_dossier_result_valid(r jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  IF r ? 'pricingStatus' THEN
    IF r->>'pricingStatus' IS DISTINCT FROM 'pricing_unknown'
      OR r->>'provider' IS DISTINCT FROM 'anthropic'
      OR r->'costMicrousd' IS DISTINCT FROM 'null'::jsonb THEN RETURN false; END IF;
    RETURN public.agentic_dossier_result_valid_v1((r - 'pricingStatus') || '{"costMicrousd":0}'::jsonb);
  END IF;
  RETURN public.agentic_dossier_result_valid_v1(r);
END;
$$;
REVOKE ALL ON FUNCTION public.agentic_dossier_result_valid(jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- The promotion RPC preserves the immutable draft payload. Enforce at storage too.
ALTER TABLE public.agentic_asset_versions ADD CONSTRAINT agentic_identity_review_gate
  CHECK (payload->>'status' = 'draft' OR NOT
    jsonb_path_exists(payload, '$.issues[*] ? (@.blocking == true)'));
COMMIT;
