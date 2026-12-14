BEGIN;
CREATE TABLE public.agentic_fact_decisions (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL, asset_id text NOT NULL, asset_version integer NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^0x[a-f0-9]{64}$'),
  decision text NOT NULL CHECK (decision IN ('approve','edit','reject','pick','add','confirm_absent')),
  value jsonb, reason text NOT NULL CHECK (length(reason)<=280), reviewer text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), payload jsonb NOT NULL,
  FOREIGN KEY (tenant_id,asset_id,asset_version) REFERENCES public.agentic_asset_versions,
  CHECK (decision NOT IN ('edit','reject','add','confirm_absent') OR length(btrim(reason))>0)
);
CREATE INDEX agentic_fact_decision_scope ON public.agentic_fact_decisions(tenant_id,asset_id,sequence);
ALTER TABLE public.agentic_fact_decisions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agentic_fact_decisions FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.agentic_fact_decisions_sequence_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.agentic_fact_append_only() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Fact decisions are append-only'; END; $$;
CREATE TRIGGER agentic_fact_immutable BEFORE UPDATE OR DELETE ON public.agentic_fact_decisions
  FOR EACH ROW EXECUTE FUNCTION public.agentic_fact_append_only();
REVOKE ALL ON FUNCTION public.agentic_fact_append_only() FROM PUBLIC,anon,authenticated,service_role;
-- Backend derives actor from Privy and re-verifies every value. No client-controlled RPC proxy.
CREATE FUNCTION public.agentic_fact_access(p_operation text,p_tenant uuid,p_asset text,p_version integer,
  p_actor text,p_payload jsonb DEFAULT NULL,p_expected jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE a public.agentic_asset_versions%ROWTYPE; reviewer boolean; stamp timestamptz; result jsonb; code text;
BEGIN
  IF p_actor IS NULL OR p_actor !~ '^0x[0-9a-f]{40}$' OR p_tenant IS NULL OR p_asset IS NULL
    OR length(p_asset) NOT BETWEEN 1 AND 200 OR p_version IS NULL OR p_version<1 THEN RAISE EXCEPTION 'Review access denied' USING ERRCODE='42501'; END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text || ':' || p_asset,0));
  SELECT * INTO a FROM public.agentic_asset_versions WHERE tenant_id=p_tenant AND asset_id=p_asset AND version=p_version FOR UPDATE;
  SELECT EXISTS(SELECT 1 FROM public.agentic_asset_reviewers WHERE tenant_id=p_tenant AND wallet=p_actor) INTO reviewer;
  IF a.version IS NULL OR (NOT reviewer AND (p_operation IS DISTINCT FROM 'read' OR NOT public.agentic_task_member(p_tenant,p_actor))) THEN
    RAISE EXCEPTION 'Review access denied' USING ERRCODE='42501'; END IF;
  IF p_operation='decide' THEN
    IF p_version<>(SELECT max(version) FROM public.agentic_asset_versions WHERE tenant_id=p_tenant AND asset_id=p_asset)
      OR a.payload->'typedFacts' IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'Stale review'; END IF;
    IF jsonb_path_exists(a.payload,'$.issues[*] ? (@.blocking == true)') THEN RAISE EXCEPTION 'Identity blocked'; END IF;
    code := p_payload->>'reasonCode';
    IF code IS NULL OR code !~ '^(enum_cue_missing|review_(action_cue_missing|action_missing|prospective_missing|prospective_without_marker|scope[^:]*|polarity|direction[^:]*|only[^:]*|power_cue|payout_not_asset|appliesTo_missing)|two_run_disagreement|two_run_ambiguous|payout_not_asset|one_run_only|unkeyed|automatic|missing_mandatory)(:|$)' THEN
      RAISE EXCEPTION 'Structural failure cannot be approved'; END IF;
    IF p_payload->>'decision' IS NULL OR p_payload->>'fingerprint' IS NULL OR p_payload->>'reason' IS NULL
      OR (p_payload->>'decision' IN ('approve','edit','pick','add') AND jsonb_typeof(p_payload->'value') IS DISTINCT FROM 'object') THEN RAISE EXCEPTION 'Invalid decision'; END IF;
    -- A dossier conflict can never be collapsed even if the backend supplies an incorrect reason code.
    IF p_payload->'value'->>'status'='stated' AND a.payload->'dossier'->(p_payload->'value'->>'field')->>'status'='conflicting' THEN
      RAISE EXCEPTION 'Conflict must be preserved'; END IF;
    stamp := clock_timestamp();
    result := p_payload || jsonb_build_object('tenantId',p_tenant,'assetId',p_asset,'version',p_version,
      'reviewer',p_actor,'createdAt',stamp,'timeToDecisionMs',greatest(0,extract(epoch FROM stamp-a.created_at)*1000));
    INSERT INTO public.agentic_fact_decisions(tenant_id,asset_id,asset_version,fingerprint,decision,value,reason,reviewer,created_at,payload)
      VALUES(p_tenant,p_asset,p_version,p_payload->>'fingerprint',p_payload->>'decision',p_payload->'value',p_payload->>'reason',p_actor,stamp,result);
  ELSIF p_operation NOT IN ('read','queue') OR p_operation IS NULL THEN RAISE EXCEPTION 'Review access denied'; END IF;
  RETURN jsonb_build_object('asset',a.payload,'decisions',coalesce((SELECT jsonb_agg(d.payload ORDER BY d.sequence)
    FROM public.agentic_fact_decisions d WHERE d.tenant_id=p_tenant AND d.asset_id=p_asset),'[]'::jsonb));
END; $$;
REVOKE ALL ON FUNCTION public.agentic_fact_access(text,uuid,text,integer,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agentic_fact_access(text,uuid,text,integer,text,jsonb,jsonb) TO service_role;
COMMIT;
