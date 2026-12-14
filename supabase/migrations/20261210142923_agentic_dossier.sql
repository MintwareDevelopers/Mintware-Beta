BEGIN;
-- Additive T1 migration. No remote application. Legacy deterministic results remain valid.
CREATE FUNCTION public.agentic_dossier_result_valid(r jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE k text;
BEGIN
  IF r IS NULL OR jsonb_typeof(r)<>'object' OR r->>'artifactDigest' IS NULL
    OR r->>'artifactDigest' !~ '^[a-f0-9]{64}$' OR r->>'provider' IS NULL
    OR r->>'provider' NOT IN ('deterministic','anthropic')
    OR r->>'implementationVersion' IS NULL OR r->>'implementationVersion' !~ '^[a-zA-Z0-9._-]{1,80}$' THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(r) key WHERE key NOT IN
    ('artifactDigest','inputTokens','outputTokens','costMicrousd','provider','implementationVersion','model','promptVersion','cacheReadTokens','cacheWriteTokens')) THEN RETURN false; END IF;
  FOREACH k IN ARRAY ARRAY['inputTokens','outputTokens','costMicrousd'] LOOP
    IF jsonb_typeof(r->k) IS DISTINCT FROM 'number' OR r->>k !~ '^[0-9]+$' OR (r->>k)::numeric>9007199254740991 THEN RETURN false; END IF;
  END LOOP;
  FOREACH k IN ARRAY ARRAY['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens'] LOOP
    IF r ? k AND (jsonb_typeof(r->k) IS DISTINCT FROM 'number' OR r->>k !~ '^[0-9]+$' OR (r->>k)::numeric>2147483647) THEN RETURN false; END IF;
  END LOOP;
  IF r ? 'model' AND (jsonb_typeof(r->'model')<>'string' OR r->>'model' !~ '^[a-zA-Z0-9._-]{1,100}$') THEN RETURN false; END IF;
  IF r ? 'promptVersion' AND (jsonb_typeof(r->'promptVersion')<>'string' OR r->>'promptVersion' !~ '^[a-zA-Z0-9._-]{1,80}$') THEN RETURN false; END IF;
  IF r->>'provider'='deterministic' THEN RETURN r->'costMicrousd'='0'::jsonb; END IF;
  RETURN r ?& ARRAY['model','promptVersion','cacheReadTokens','cacheWriteTokens'];
END;
$$;
CREATE OR REPLACE FUNCTION public.agentic_task_worker(p_tenant uuid,p_task uuid,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  t public.agentic_tasks%ROWTYPE; p public.agentic_task_plans%ROWTYPE;
  a public.agentic_task_approvals%ROWTYPE; attempt public.agentic_task_attempts%ROWTYPE;
  op text := p_request->>'operation'; worker uuid := (p_request->>'workerId')::uuid; asset jsonb;
BEGIN
  IF p_tenant IS NULL OR p_task IS NULL OR worker IS NULL THEN RAISE EXCEPTION 'Worker scope required'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':task:' || p_task::text,0));
  SELECT * INTO t FROM public.agentic_tasks WHERE tenant_id=p_tenant AND task_id=p_task FOR UPDATE;
  IF t.task_id IS NULL THEN RAISE EXCEPTION 'Task unavailable'; END IF;
  IF op='inspect' THEN RETURN public.agentic_task_snapshot(p_tenant,p_task); END IF;
  SELECT * INTO p FROM public.agentic_task_plans WHERE tenant_id=p_tenant AND task_id=p_task AND version=t.plan_version;
  SELECT * INTO a FROM public.agentic_task_approvals WHERE tenant_id=p_tenant AND task_id=p_task
    AND plan_version=t.plan_version AND plan_digest=p.digest AND revoked_at IS NULL AND expires_at>clock_timestamp()
    ORDER BY created_at DESC LIMIT 1;
  IF a.approval_id IS NULL OR (p.payload->>'expiresAt')::timestamptz<=clock_timestamp()
    OR NOT public.agentic_task_member(p_tenant,t.principal)
    OR (p.payload->>'action'='prepare_issuer_package' AND NOT EXISTS(SELECT 1 FROM public.agentic_asset_reviewers WHERE tenant_id=p_tenant AND wallet=a.approver))
    OR (p.payload->>'action'='prepare_investor_plan' AND a.approver<>t.principal) THEN RAISE EXCEPTION 'Task authority unavailable'; END IF;
  SELECT payload INTO asset FROM public.agentic_asset_versions WHERE tenant_id=p_tenant AND asset_id=p.asset_id AND version=p.asset_version;
  IF asset IS NULL OR EXISTS(SELECT 1 FROM public.agentic_asset_versions WHERE tenant_id=p_tenant AND asset_id=p.asset_id
    AND version>p.asset_version AND (p.payload->>'action'='prepare_issuer_package' OR payload->>'status'='published'))
    OR (p.payload->>'action'='prepare_investor_plan' AND (asset->>'status'<>'published' OR EXISTS(
      SELECT 1 FROM jsonb_array_elements(asset->'evidence') e WHERE (e->>'expiresAt')::timestamptz<=clock_timestamp()))) THEN
    RAISE EXCEPTION 'Asset version unavailable';
  END IF;
  IF op='claim' THEN
    IF t.state NOT IN ('ready','running') OR (t.state='running' AND t.lease_until>clock_timestamp()) THEN RAISE EXCEPTION 'Task not claimable'; END IF;
    INSERT INTO public.agentic_task_attempts(tenant_id,task_id,plan_version,state) VALUES(p_tenant,p_task,t.plan_version,'running')
      ON CONFLICT(tenant_id,task_id,plan_version) DO NOTHING;
    SELECT * INTO attempt FROM public.agentic_task_attempts WHERE tenant_id=p_tenant AND task_id=p_task AND plan_version=t.plan_version;
    -- Revoked/failed attempts require a new plan. Never restart a terminal attempt.
    IF attempt.state<>'running' THEN RAISE EXCEPTION 'Attempt cannot be replayed'; END IF;
    UPDATE public.agentic_tasks SET state='running',revision=revision+1,fence=fence+1,
      worker_id=worker,lease_until=least(clock_timestamp()+interval '60 seconds',a.expires_at,(p.payload->>'expiresAt')::timestamptz),
      attempt_id=attempt.attempt_id WHERE tenant_id=p_tenant AND task_id=p_task;
  ELSE
    IF t.state<>'running' OR t.worker_id IS DISTINCT FROM worker OR t.fence IS DISTINCT FROM (p_request->>'fence')::integer
      OR t.attempt_id IS DISTINCT FROM (p_request->>'attemptId')::uuid OR t.lease_until<=clock_timestamp() THEN
      RAISE EXCEPTION 'Stale worker lease';
    END IF;
    IF op='heartbeat' THEN
      UPDATE public.agentic_tasks SET revision=revision+1,
        lease_until=least(clock_timestamp()+interval '60 seconds',a.expires_at,(p.payload->>'expiresAt')::timestamptz)
        WHERE tenant_id=p_tenant AND task_id=p_task;
    ELSIF op IN ('result','fail') THEN
      IF op='result' AND NOT public.agentic_dossier_result_valid(p_request->'result') THEN RAISE EXCEPTION 'Invalid preparation result'; END IF;
      UPDATE public.agentic_task_attempts SET state=CASE WHEN op='result' THEN 'result_ready' ELSE 'failed' END,
        result=CASE WHEN op='result' THEN p_request->'result' ELSE NULL END WHERE attempt_id=t.attempt_id;
      UPDATE public.agentic_tasks SET state=CASE WHEN op='result' THEN 'result_ready' ELSE 'failed' END,
        revision=revision+1,lease_until=NULL,worker_id=NULL WHERE tenant_id=p_tenant AND task_id=p_task;
    ELSE RAISE EXCEPTION 'Unsupported worker operation'; END IF;
  END IF;
  PERFORM public.agentic_task_event(p_tenant,p_task,op);
  RETURN public.agentic_task_snapshot(p_tenant,p_task);
END;
$$;

-- Atomically fence the worker result and create the next immutable draft. Any failure rolls both back.
CREATE FUNCTION public.agentic_dossier_complete(p_tenant uuid,p_task uuid,p_actor text,p_payload jsonb,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t public.agentic_tasks%ROWTYPE; p public.agentic_task_plans%ROWTYPE; old_asset jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':task:' || p_task::text,0));
  SELECT * INTO t FROM public.agentic_tasks WHERE tenant_id=p_tenant AND task_id=p_task FOR UPDATE;
  SELECT * INTO p FROM public.agentic_task_plans WHERE tenant_id=p_tenant AND task_id=p_task AND version=t.plan_version;
  IF t.principal IS DISTINCT FROM p_actor OR p.payload->>'action' IS DISTINCT FROM 'prepare_issuer_package'
    OR p_request->>'operation' IS DISTINCT FROM 'result'
    OR p_payload->>'tenantId' IS DISTINCT FROM p_tenant::text OR p_payload->>'assetId' IS DISTINCT FROM p.asset_id
    OR (p_payload->>'version')::integer IS DISTINCT FROM p.asset_version+1
    OR p_payload->>'status' IS DISTINCT FROM 'draft' OR p_payload->'review' IS DISTINCT FROM 'null'::jsonb
    OR (p_payload->'token'->>'chainId')::bigint IS DISTINCT FROM (p.payload->>'chainId')::bigint THEN
    RAISE EXCEPTION 'Dossier scope mismatch';
  END IF;
  SELECT payload INTO old_asset FROM public.agentic_asset_versions WHERE tenant_id=p_tenant AND asset_id=p.asset_id AND version=p.asset_version;
  IF p_payload->'token'->>'address' IS DISTINCT FROM old_asset->'token'->>'address' THEN RAISE EXCEPTION 'Token mismatch'; END IF;
  PERFORM public.agentic_task_worker(p_tenant,p_task,p_request);
  RETURN public.agentic_asset_access('create',p_tenant,p.asset_id,p.asset_version+1,p_actor,p_payload);
END;
$$;
REVOKE ALL ON FUNCTION public.agentic_dossier_result_valid(jsonb),public.agentic_dossier_complete(uuid,uuid,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agentic_dossier_complete(uuid,uuid,text,jsonb,jsonb) TO service_role;
COMMIT;
