BEGIN;
-- Keep the established grants/identity/structural boundary; serialize the history
-- the server used to validate group membership under the same asset lock.
ALTER FUNCTION public.agentic_fact_access(text,uuid,text,integer,text,jsonb,jsonb) RENAME TO agentic_fact_access_unserialized;
REVOKE ALL ON FUNCTION public.agentic_fact_access_unserialized(text,uuid,text,integer,text,jsonb,jsonb) FROM service_role;
CREATE FUNCTION public.agentic_fact_access(p_operation text,p_tenant uuid,p_asset text,p_version integer,
  p_actor text,p_payload jsonb DEFAULT NULL,p_expected jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE snapshot jsonb;
BEGIN
  IF p_operation='decide' THEN
    snapshot := public.agentic_fact_access_unserialized('queue',p_tenant,p_asset,p_version,p_actor);
    IF p_expected->'decisions' IS DISTINCT FROM snapshot->'decisions' THEN RAISE EXCEPTION 'Stale review history'; END IF;
    RETURN public.agentic_fact_access_unserialized(p_operation,p_tenant,p_asset,p_version,p_actor,p_payload,p_expected->'bundle');
  END IF;
  RETURN public.agentic_fact_access_unserialized(p_operation,p_tenant,p_asset,p_version,p_actor,p_payload,p_expected);
END; $$;
REVOKE ALL ON FUNCTION public.agentic_fact_access(text,uuid,text,integer,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agentic_fact_access(text,uuid,text,integer,text,jsonb,jsonb) TO service_role;
COMMIT;
