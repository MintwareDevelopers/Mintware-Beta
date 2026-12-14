-- Inactive, nonfinancial preparation workflows. No signing, admission or provider spend.
BEGIN;
CREATE TABLE public.agentic_tasks (
  tenant_id uuid NOT NULL REFERENCES public.orgs(id), task_id uuid NOT NULL,
  principal text NOT NULL, state text NOT NULL CHECK (state IN ('awaiting_approval','ready','running','result_ready','failed','canceled')),
  revision integer NOT NULL DEFAULT 1, plan_version integer NOT NULL DEFAULT 1,
  fence integer NOT NULL DEFAULT 0, lease_until timestamptz, worker_id uuid, attempt_id uuid,
  PRIMARY KEY (tenant_id,task_id)
);
CREATE TABLE public.agentic_task_plans (
  tenant_id uuid NOT NULL, task_id uuid NOT NULL, version integer NOT NULL,
  asset_id text NOT NULL, asset_version integer NOT NULL, payload jsonb NOT NULL, digest text NOT NULL,
  PRIMARY KEY (tenant_id,task_id,version),
  FOREIGN KEY (tenant_id,task_id) REFERENCES public.agentic_tasks,
  FOREIGN KEY (tenant_id,asset_id,asset_version) REFERENCES public.agentic_asset_versions
);
CREATE TABLE public.agentic_task_approvals (
  approval_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, task_id uuid NOT NULL,
  plan_version integer NOT NULL, plan_digest text NOT NULL, approver text NOT NULL,
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz,
  FOREIGN KEY (tenant_id,task_id,plan_version) REFERENCES public.agentic_task_plans
);
CREATE INDEX agentic_task_approvals_scope ON public.agentic_task_approvals(tenant_id,task_id,plan_version);
CREATE TABLE public.agentic_task_attempts (
  attempt_id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id uuid NOT NULL, task_id uuid NOT NULL,
  plan_version integer NOT NULL, state text NOT NULL CHECK (state IN ('running','result_ready','failed','superseded','canceled')),
  result jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id,task_id,plan_version),
  FOREIGN KEY (tenant_id,task_id,plan_version) REFERENCES public.agentic_task_plans
);
CREATE TABLE public.agentic_task_events (
  tenant_id uuid NOT NULL, task_id uuid NOT NULL, revision integer NOT NULL,
  kind text NOT NULL, plan_version integer NOT NULL, fence integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (tenant_id,task_id,revision), FOREIGN KEY (tenant_id,task_id) REFERENCES public.agentic_tasks
);
-- Result usage is stored with the attempt, once, including fixed provider/version and zero cost.
-- No arbitrary message/log field exists in events. Full JSON schemas are enforced by the server repository.
ALTER TABLE public.agentic_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_task_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_task_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_task_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_task_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agentic_tasks,public.agentic_task_plans,public.agentic_task_approvals,
  public.agentic_task_attempts,public.agentic_task_events FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.agentic_task_member(p_tenant uuid,p_actor text) RETURNS boolean
LANGUAGE sql SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.orgs WHERE id=p_tenant AND lower(owner_wallet)=p_actor)
    OR EXISTS(SELECT 1 FROM public.org_members WHERE org_id=p_tenant AND lower(wallet)=p_actor AND status='active');
$$;
CREATE FUNCTION public.agentic_task_snapshot(p_tenant uuid,p_task uuid) RETURNS jsonb
LANGUAGE sql SET search_path='' AS $$
  SELECT to_jsonb(t) || jsonb_build_object('plan',p.payload,'plan_digest',p.digest,
      'approvals',coalesce((SELECT jsonb_agg(jsonb_build_object('approvalId',a.approval_id,'planVersion',a.plan_version,
        'planDigest',a.plan_digest,'approver',a.approver,'expiresAt',a.expires_at,'revokedAt',a.revoked_at) ORDER BY a.created_at,a.approval_id)
        FROM public.agentic_task_approvals a WHERE a.tenant_id=t.tenant_id AND a.task_id=t.task_id),'[]'::jsonb),
      'events',coalesce((SELECT jsonb_agg(jsonb_build_object('revision',e.revision,'kind',e.kind,'planVersion',e.plan_version,
        'fence',e.fence,'createdAt',e.created_at) ORDER BY e.revision) FROM public.agentic_task_events e
        WHERE e.tenant_id=t.tenant_id AND e.task_id=t.task_id),'[]'::jsonb),
      'result',(SELECT a.result FROM public.agentic_task_attempts a WHERE a.attempt_id=t.attempt_id))
    FROM public.agentic_tasks t JOIN public.agentic_task_plans p
    ON p.tenant_id=t.tenant_id AND p.task_id=t.task_id AND p.version=t.plan_version
    WHERE t.tenant_id=p_tenant AND t.task_id=p_task;
$$;
CREATE FUNCTION public.agentic_task_event(p_tenant uuid,p_task uuid,p_kind text) RETURNS void
LANGUAGE sql SET search_path='' AS $$
  INSERT INTO public.agentic_task_events(tenant_id,task_id,revision,kind,plan_version,fence)
    SELECT tenant_id,task_id,revision,p_kind,plan_version,fence FROM public.agentic_tasks
    WHERE tenant_id=p_tenant AND task_id=p_task;
$$;

-- Authentication is performed by the Privy-backed server repository. This service-only
-- definer intentionally owns the tables; service_role cannot bypass these checks via DML.
CREATE FUNCTION public.agentic_task_user(p_tenant uuid,p_task uuid,p_actor text,p_request jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  t public.agentic_tasks%ROWTYPE; p public.agentic_task_plans%ROWTYPE;
  op text := p_request->>'operation'; body jsonb := p_request->'plan';
  reviewer boolean; is_member boolean; expiry timestamptz; asset jsonb;
BEGIN
  IF p_tenant IS NULL OR p_task IS NULL OR p_actor IS NULL OR p_actor !~ '^0x[0-9a-f]{40}$' THEN
    RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_tenant::text || ':task:' || p_task::text,0));
  SELECT * INTO t FROM public.agentic_tasks WHERE tenant_id=p_tenant AND task_id=p_task FOR UPDATE;
  is_member := public.agentic_task_member(p_tenant,p_actor);
  SELECT EXISTS(SELECT 1 FROM public.agentic_asset_reviewers WHERE tenant_id=p_tenant AND wallet=p_actor) INTO reviewer;
  IF t.task_id IS NOT NULL THEN
    SELECT * INTO p FROM public.agentic_task_plans WHERE tenant_id=p_tenant AND task_id=p_task AND version=t.plan_version;
    IF NOT ((t.principal=p_actor AND is_member) OR (reviewer AND p.payload->>'action'='prepare_issuer_package')) THEN
      RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501';
    END IF;
    IF op='read' THEN RETURN public.agentic_task_snapshot(p_tenant,p_task); END IF;
  ELSIF op IS DISTINCT FROM 'create' OR NOT is_member THEN
    RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501';
  END IF;
  IF (p_request->>'expectedRevision')::integer IS DISTINCT FROM coalesce(t.revision,0) THEN
    RAISE EXCEPTION 'Task revision conflict' USING ERRCODE='40001';
  END IF;
  IF t.state='canceled' THEN RAISE EXCEPTION 'Task is canceled'; END IF;
  IF op IN ('create','revise') THEN
    IF (op='create' AND t.task_id IS NOT NULL) OR (op='revise' AND (t.principal IS DISTINCT FROM p_actor OR NOT is_member)) THEN
      RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501';
    END IF;
    IF body IS NULL OR body->>'action' IS NULL OR body->>'action' NOT IN ('prepare_issuer_package','prepare_investor_plan')
      OR body->>'policyVersion' IS DISTINCT FROM 'preparation-v1' OR body->'executable' IS DISTINCT FROM 'false'::jsonb THEN
      RAISE EXCEPTION 'Unsupported preparation plan';
    END IF;
    IF op='revise' AND body->>'action' IS DISTINCT FROM p.payload->>'action' THEN RAISE EXCEPTION 'Task kind is immutable'; END IF;
    expiry := (body->>'expiresAt')::timestamptz;
    IF expiry IS NULL OR expiry <= clock_timestamp() OR expiry > clock_timestamp()+interval '7 days' THEN RAISE EXCEPTION 'Invalid plan expiry'; END IF;
    SELECT payload INTO asset FROM public.agentic_asset_versions WHERE tenant_id=p_tenant
      AND asset_id=body->>'assetId' AND version=(body->>'assetVersion')::integer;
    IF asset IS NULL OR asset->'token'->>'chainId' IS DISTINCT FROM body->>'chainId'
      OR (body->>'action'='prepare_investor_plan' AND asset->>'status'<>'published') THEN RAISE EXCEPTION 'Asset unavailable'; END IF;
    IF op='create' THEN
      INSERT INTO public.agentic_tasks(tenant_id,task_id,principal,state) VALUES(p_tenant,p_task,p_actor,'awaiting_approval') RETURNING * INTO t;
    ELSE
      UPDATE public.agentic_task_approvals SET revoked_at=clock_timestamp() WHERE tenant_id=p_tenant AND task_id=p_task AND revoked_at IS NULL;
      UPDATE public.agentic_task_attempts SET state='superseded' WHERE tenant_id=p_tenant AND task_id=p_task AND state='running';
      UPDATE public.agentic_tasks SET state='awaiting_approval',revision=revision+1,plan_version=plan_version+1,
        fence=fence+1,lease_until=NULL,worker_id=NULL,attempt_id=NULL WHERE tenant_id=p_tenant AND task_id=p_task RETURNING * INTO t;
    END IF;
    INSERT INTO public.agentic_task_plans VALUES(p_tenant,p_task,t.plan_version,body->>'assetId',(body->>'assetVersion')::integer,
      body,encode(sha256(convert_to(body::text,'UTF8')),'hex'));
  ELSIF op='approve' THEN
    IF NOT ((p.payload->>'action'='prepare_investor_plan' AND t.principal=p_actor AND is_member)
      OR (p.payload->>'action'='prepare_issuer_package' AND reviewer AND t.principal<>p_actor)) THEN
      RAISE EXCEPTION 'Task approval denied' USING ERRCODE='42501';
    END IF;
    IF EXISTS(SELECT 1 FROM public.agentic_task_attempts WHERE tenant_id=p_tenant AND task_id=p_task
      AND plan_version=t.plan_version AND state<>'running') THEN RAISE EXCEPTION 'New plan required after terminal attempt'; END IF;
    expiry := (p_request->>'expiresAt')::timestamptz;
    IF t.state NOT IN ('awaiting_approval','ready') OR p.digest IS DISTINCT FROM p_request->>'planDigest'
      OR expiry IS NULL OR expiry<=clock_timestamp() OR expiry>(p.payload->>'expiresAt')::timestamptz THEN
      RAISE EXCEPTION 'Approval does not match current plan';
    END IF;
    UPDATE public.agentic_task_approvals SET revoked_at=clock_timestamp() WHERE tenant_id=p_tenant AND task_id=p_task AND revoked_at IS NULL;
    INSERT INTO public.agentic_task_approvals(tenant_id,task_id,plan_version,plan_digest,approver,expires_at)
      VALUES(p_tenant,p_task,t.plan_version,p.digest,p_actor,expiry);
    UPDATE public.agentic_tasks SET state='ready',revision=revision+1 WHERE tenant_id=p_tenant AND task_id=p_task;
  ELSIF op IN ('revoke','cancel') THEN
    IF op='cancel' AND t.principal<>p_actor THEN RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501'; END IF;
    -- Owner can always stop work. A reviewer can revoke only their own approval.
    IF t.principal<>p_actor AND NOT EXISTS(SELECT 1 FROM public.agentic_task_approvals WHERE tenant_id=p_tenant AND task_id=p_task AND approver=p_actor AND revoked_at IS NULL) THEN
      RAISE EXCEPTION 'Task access denied' USING ERRCODE='42501';
    END IF;
    UPDATE public.agentic_task_approvals SET revoked_at=clock_timestamp() WHERE tenant_id=p_tenant AND task_id=p_task AND revoked_at IS NULL;
    UPDATE public.agentic_task_attempts SET state=CASE WHEN op='cancel' THEN 'canceled' ELSE 'superseded' END
      WHERE tenant_id=p_tenant AND task_id=p_task AND state='running';
    UPDATE public.agentic_tasks SET state=CASE WHEN op='cancel' THEN 'canceled' ELSE 'awaiting_approval' END,
      revision=revision+1,fence=fence+1,lease_until=NULL,worker_id=NULL WHERE tenant_id=p_tenant AND task_id=p_task;
  ELSE RAISE EXCEPTION 'Unsupported task operation';
  END IF;
  PERFORM public.agentic_task_event(p_tenant,p_task,op);
  RETURN public.agentic_task_snapshot(p_tenant,p_task);
END;
$$;

CREATE FUNCTION public.agentic_task_worker(p_tenant uuid,p_task uuid,p_request jsonb) RETURNS jsonb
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
      IF op='result' AND (p_request->'result' IS NULL OR p_request->'result'->>'artifactDigest' IS NULL
        OR p_request->'result'->>'artifactDigest' !~ '^[a-f0-9]{64}$'
        OR p_request->'result'->>'provider' IS DISTINCT FROM 'deterministic'
        OR p_request->'result'->'costMicrousd' IS DISTINCT FROM '0'::jsonb) THEN RAISE EXCEPTION 'Invalid preparation result'; END IF;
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
REVOKE ALL ON FUNCTION public.agentic_task_member(uuid,text), public.agentic_task_snapshot(uuid,uuid),
  public.agentic_task_event(uuid,uuid,text),public.agentic_task_user(uuid,uuid,text,jsonb),public.agentic_task_worker(uuid,uuid,jsonb)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agentic_task_user(uuid,uuid,text,jsonb),public.agentic_task_worker(uuid,uuid,jsonb) TO service_role;
COMMIT;
