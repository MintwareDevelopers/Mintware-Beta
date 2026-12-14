BEGIN;
CREATE TABLE public.agentic_monitor_operators (tenant_id uuid REFERENCES public.orgs(id), wallet text CHECK(wallet ~ '^0x[0-9a-f]{40}$'), PRIMARY KEY(tenant_id,wallet));
CREATE TABLE public.agentic_monitor_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.orgs(id), chain_id bigint NOT NULL,
  block_number numeric NOT NULL, observed_at bigint NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE public.agentic_monitor_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL REFERENCES public.orgs(id), chain_id bigint NOT NULL,
  dedupe_key text NOT NULL, status text NOT NULL CHECK(status IN ('open','acknowledged','resolved')),
  first_seen bigint NOT NULL, last_seen bigint NOT NULL, last_critical_at bigint, previous_id uuid REFERENCES public.agentic_monitor_findings(id), payload jsonb NOT NULL
);
CREATE UNIQUE INDEX agentic_monitor_active ON public.agentic_monitor_findings(tenant_id,dedupe_key) WHERE status <> 'resolved';
CREATE TABLE public.agentic_monitor_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, finding_id uuid NOT NULL REFERENCES public.agentic_monitor_findings(id),
  run_id uuid REFERENCES public.agentic_monitor_runs(id), kind text NOT NULL, actor text, note text, payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.agentic_monitor_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_monitor_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_monitor_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_monitor_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agentic_monitor_operators,public.agentic_monitor_runs,public.agentic_monitor_findings,public.agentic_monitor_events FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.agentic_monitor_rows(p_tenant uuid) RETURNS jsonb LANGUAGE sql SET search_path='' AS $$
 SELECT coalesce(jsonb_agg(payload || jsonb_build_object('id',id,'status',status,'firstSeen',first_seen,'lastSeen',last_seen,'previousId',previous_id,'lastCriticalAt',last_critical_at) ORDER BY last_seen DESC,id),'[]')
 FROM public.agentic_monitor_findings WHERE tenant_id=p_tenant;
$$;
CREATE FUNCTION public.agentic_monitor_access(p_tenant uuid,p_actor text,p_id uuid DEFAULT NULL,p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE member boolean; reviewer boolean; operator boolean; f public.agentic_monitor_findings%ROWTYPE;
BEGIN
 IF p_actor IS NULL OR p_actor !~ '^0x[0-9a-f]{40}$' THEN RAISE EXCEPTION 'Monitor access denied' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':monitor',0));
 member := public.agentic_task_member(p_tenant,p_actor);
 reviewer := EXISTS(SELECT 1 FROM public.agentic_asset_reviewers WHERE tenant_id=p_tenant AND wallet=p_actor);
 operator := EXISTS(SELECT 1 FROM public.agentic_monitor_operators WHERE tenant_id=p_tenant AND wallet=p_actor);
 IF NOT (member OR reviewer OR operator) THEN RAISE EXCEPTION 'Monitor access denied' USING ERRCODE='42501'; END IF;
 IF p_id IS NOT NULL THEN
  SELECT * INTO f FROM public.agentic_monitor_findings WHERE tenant_id=p_tenant AND id=p_id FOR UPDATE;
  IF f.id IS NULL OR f.status='resolved' OR length(trim(coalesce(p_note,''))) NOT BETWEEN 1 AND 280
   OR NOT ((member AND f.payload->'route' ? 'issuer') OR (reviewer AND f.payload->'route' ? 'reviewer') OR (operator AND f.payload->'route' ? 'operator')) THEN
   RAISE EXCEPTION 'Acknowledgement denied' USING ERRCODE='42501';
  END IF;
  UPDATE public.agentic_monitor_findings SET status='acknowledged' WHERE id=p_id;
  INSERT INTO public.agentic_monitor_events(finding_id,kind,actor,note,payload) VALUES(p_id,'acknowledged',p_actor,trim(p_note),f.payload);
 END IF;
 RETURN jsonb_build_object('findings',public.agentic_monitor_rows(p_tenant),'runs',coalesce((SELECT jsonb_agg(jsonb_build_object('chainId',r.chain_id,'blockNumber',r.block_number::text,'observedAt',r.observed_at,'errors',r.payload->'errors')) FROM (SELECT DISTINCT ON (chain_id) * FROM public.agentic_monitor_runs WHERE tenant_id=p_tenant ORDER BY chain_id,block_number DESC) r),'[]'));
END; $$;

-- Internal runner boundary: the server derives every check/route, never forwards caller snapshots.
CREATE FUNCTION public.agentic_monitor_worker(p_tenant uuid,p_chain bigint,p_run jsonb DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE run_id uuid; item jsonb; f public.agentic_monitor_findings%ROWTYPE; old_id uuid; stamp bigint; block numeric;
BEGIN
 IF p_tenant IS NULL OR p_chain IS NULL OR p_chain<=0 THEN RAISE EXCEPTION 'Invalid monitor scope'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':monitor',0));
 IF p_run IS NULL THEN
  RETURN jsonb_build_object('findings',public.agentic_monitor_rows(p_tenant),
   'assets',coalesce((SELECT jsonb_agg(v.payload) FROM public.agentic_asset_versions v WHERE v.tenant_id=p_tenant AND v.payload->>'status'='published'
    AND (v.payload->'token'->>'chainId')::bigint=p_chain AND NOT EXISTS(SELECT 1 FROM public.agentic_asset_versions newer WHERE newer.tenant_id=v.tenant_id AND newer.asset_id=v.asset_id AND newer.version>v.version AND newer.payload->>'status'='published')),'[]'),
   'plans',coalesce((SELECT jsonb_agg(jsonb_build_object('wallet',t.principal,'digest',p.payload->>'inputDigest','assetId',p.asset_id)) FROM public.agentic_tasks t JOIN public.agentic_task_plans p ON p.tenant_id=t.tenant_id AND p.task_id=t.task_id AND p.version=t.plan_version
    WHERE t.tenant_id=p_tenant AND p.payload->>'action'='prepare_investor_plan' AND (p.payload->>'chainId')::bigint=p_chain AND t.state IN ('awaiting_approval','ready','running','result_ready') AND (p.payload->>'expiresAt')::timestamptz>clock_timestamp()),'[]'),
   -- Preserve the last successful observation for each check across partial failures.
   'previous',jsonb_build_object('snapshots',coalesce((SELECT jsonb_agg(latest.snap) FROM (
    SELECT DISTINCT ON (s->>'kind',s->'subject'->>'type',lower(s->'subject'->>'id'),s->'subject'->>'assetId',lower(s->'subject'->>'market')) s AS snap
    FROM public.agentic_monitor_runs r CROSS JOIN LATERAL jsonb_array_elements(r.payload->'snapshots') s
    WHERE r.tenant_id=p_tenant AND r.chain_id=p_chain
    ORDER BY s->>'kind',s->'subject'->>'type',lower(s->'subject'->>'id'),s->'subject'->>'assetId',lower(s->'subject'->>'market'),r.block_number DESC
   ) latest),'[]')));
 END IF;
 stamp := (p_run->>'observedAt')::bigint; block := (p_run->>'blockNumber')::numeric;
 IF stamp IS NULL OR block IS NULL OR stamp<=0 OR block<0 OR jsonb_typeof(p_run->'checked') IS DISTINCT FROM 'array' OR jsonb_typeof(p_run->'findings') IS DISTINCT FROM 'array'
  OR EXISTS(SELECT 1 FROM public.agentic_monitor_runs WHERE tenant_id=p_tenant AND chain_id=p_chain AND (block_number>=block OR observed_at>stamp)) THEN RAISE EXCEPTION 'Invalid or out-of-order monitor run'; END IF;
 INSERT INTO public.agentic_monitor_runs(tenant_id,chain_id,block_number,observed_at,payload) VALUES(p_tenant,p_chain,block,stamp,p_run) RETURNING id INTO run_id;
 FOR item IN SELECT value FROM jsonb_array_elements(p_run->'findings') LOOP
  IF (item->>'chainId')::bigint IS DISTINCT FROM p_chain OR (item->>'blockNumber')::numeric IS DISTINCT FROM block OR (item->>'observedAt')::bigint IS DISTINCT FROM stamp
   OR item->>'severity' IS NULL OR item->>'severity' NOT IN ('info','warn','critical') OR NOT (p_run->'checked' ? (item->>'dedupeKey')) THEN RAISE EXCEPTION 'Finding scope mismatch'; END IF;
  SELECT * INTO f FROM public.agentic_monitor_findings WHERE tenant_id=p_tenant AND dedupe_key=item->>'dedupeKey' AND status<>'resolved' FOR UPDATE;
  IF f.id IS NULL THEN
   SELECT id INTO old_id FROM public.agentic_monitor_findings WHERE tenant_id=p_tenant AND dedupe_key=item->>'dedupeKey' ORDER BY last_seen DESC LIMIT 1;
   INSERT INTO public.agentic_monitor_findings(tenant_id,chain_id,dedupe_key,status,first_seen,last_seen,last_critical_at,previous_id,payload)
    VALUES(p_tenant,p_chain,item->>'dedupeKey','open',stamp,stamp,CASE WHEN item->>'severity'='critical' THEN extract(epoch FROM clock_timestamp())::bigint END,old_id,item) RETURNING * INTO f;
  ELSE
   UPDATE public.agentic_monitor_findings SET last_seen=stamp,payload=item,last_critical_at=CASE WHEN item->>'severity'='critical' THEN extract(epoch FROM clock_timestamp())::bigint ELSE last_critical_at END,
    status=CASE WHEN item->>'severity' IS DISTINCT FROM payload->>'severity' OR item->>'reason' IS DISTINCT FROM payload->>'reason' THEN 'open' ELSE status END WHERE id=f.id RETURNING * INTO f;
  END IF;
  INSERT INTO public.agentic_monitor_events(finding_id,run_id,kind,payload) VALUES(f.id,run_id,f.status,item);
 END LOOP;
 FOR f IN SELECT * FROM public.agentic_monitor_findings WHERE tenant_id=p_tenant AND chain_id=p_chain AND status<>'resolved'
  AND p_run->'checked' ? dedupe_key AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(p_run->'findings') x WHERE x->>'dedupeKey'=dedupe_key) FOR UPDATE LOOP
  UPDATE public.agentic_monitor_findings SET status='resolved',last_seen=stamp WHERE id=f.id;
  INSERT INTO public.agentic_monitor_events(finding_id,run_id,kind,payload) VALUES(f.id,run_id,'resolved',f.payload);
 END LOOP;
 RETURN public.agentic_monitor_rows(p_tenant);
END; $$;
REVOKE ALL ON FUNCTION public.agentic_monitor_rows(uuid),public.agentic_monitor_access(uuid,text,uuid,text),public.agentic_monitor_worker(uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agentic_monitor_access(uuid,text,uuid,text),public.agentic_monitor_worker(uuid,bigint,jsonb) TO service_role;
COMMIT;
