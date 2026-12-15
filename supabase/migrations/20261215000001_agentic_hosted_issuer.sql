-- T55. Code ships first, flags off. Owner applies after the seven asset migrations and T46.
BEGIN;
CREATE TABLE public.agentic_issuer_flows (
  tenant_id uuid NOT NULL REFERENCES public.orgs(id), asset_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0), payload jsonb NOT NULL,
  PRIMARY KEY (tenant_id, asset_id)
);
-- Private bounded document storage: no bucket, public URL or browser table grants.
CREATE TABLE public.agentic_issuer_documents (
  tenant_id uuid NOT NULL, asset_id text NOT NULL, id uuid NOT NULL,
  content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 128000),
  metadata jsonb NOT NULL, PRIMARY KEY (tenant_id, asset_id, id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES public.agentic_issuer_flows(tenant_id, asset_id)
);
ALTER TABLE public.agentic_issuer_flows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agentic_issuer_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agentic_issuer_flows, public.agentic_issuer_documents FROM PUBLIC, anon, authenticated, service_role;

-- All identity arguments are server-derived from fresh Privy verification. Service role only.
-- Membership is checked on every call, including document access and before a locked mutation.
CREATE FUNCTION public.agentic_issuer_access(p_operation text, p_tenant uuid, p_asset text,
  p_wallets text[], p_admin boolean, p_actor text, p_payload jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  current_record jsonb;
  next_record jsonb;
  v_revision integer;
  v_document jsonb;
BEGIN
  IF p_admin IS NULL OR p_actor IS NULL OR length(p_actor) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'issuer_access_denied' USING ERRCODE='42501';
  END IF;
  IF p_operation = 'list' THEN
    IF NOT p_admin AND NOT EXISTS (SELECT 1 FROM public.orgs o WHERE lower(o.owner_wallet)=ANY(p_wallets))
      AND NOT EXISTS (SELECT 1 FROM public.org_members m WHERE lower(m.wallet)=ANY(p_wallets)
        AND m.status='active' AND m.role IN ('issuer','admin','owner')) THEN
      RAISE EXCEPTION 'issuer_access_denied' USING ERRCODE='42501';
    END IF;
    RETURN coalesce((SELECT jsonb_agg(f.payload ORDER BY f.tenant_id, f.asset_id) FROM public.agentic_issuer_flows f
      WHERE p_admin OR EXISTS (SELECT 1 FROM public.orgs o WHERE o.id=f.tenant_id AND lower(o.owner_wallet)=ANY(p_wallets))
        OR EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id=f.tenant_id AND lower(m.wallet)=ANY(p_wallets)
          AND m.status='active' AND m.role IN ('issuer','admin','owner'))), '[]'::jsonb);
  END IF;
  IF p_tenant IS NULL OR p_asset IS NULL OR p_asset !~ '^[a-zA-Z0-9_-]{1,100}$' THEN
    RAISE EXCEPTION 'issuer_access_denied' USING ERRCODE='42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant::text || ':issuer:' || p_asset,0));
  IF NOT p_admin AND NOT EXISTS (SELECT 1 FROM public.orgs o WHERE o.id=p_tenant AND lower(o.owner_wallet)=ANY(p_wallets))
    AND NOT EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id=p_tenant AND lower(m.wallet)=ANY(p_wallets)
      AND m.status='active' AND m.role IN ('issuer','admin','owner')) THEN
    RAISE EXCEPTION 'issuer_access_denied' USING ERRCODE='42501';
  END IF;
  IF p_operation='authorize' THEN RETURN 'true'::jsonb; END IF;
  SELECT payload, revision INTO current_record,v_revision FROM public.agentic_issuer_flows
    WHERE tenant_id=p_tenant AND asset_id=p_asset FOR UPDATE;
  IF p_operation='read' THEN RETURN current_record; END IF;
  IF p_operation='document' THEN
    RETURN (SELECT metadata || jsonb_build_object('content',encode(content,'base64')) FROM public.agentic_issuer_documents
      WHERE tenant_id=p_tenant AND asset_id=p_asset AND id=(p_payload->>'id')::uuid);
  END IF;
  IF p_operation='start' THEN
    IF current_record IS NOT NULL THEN RAISE EXCEPTION 'issuer_already_started'; END IF;
    next_record := jsonb_build_object('tenantId',p_tenant,'assetId',p_asset,'revision',1,
      'token',p_payload->'token','status','documents','documents','[]'::jsonb,'questions','[]'::jsonb);
    INSERT INTO public.agentic_issuer_flows VALUES (p_tenant,p_asset,1,next_record);
  ELSE
    IF current_record IS NULL OR (p_payload->>'revision')::integer IS DISTINCT FROM v_revision THEN
      RAISE EXCEPTION 'issuer_revision_conflict' USING ERRCODE='40001';
    END IF;
    next_record := (current_record - 'review') || jsonb_build_object('revision',v_revision+1,'status','review');
    IF p_operation='upload' THEN
      IF jsonb_array_length(current_record->'documents') >= 20 THEN RAISE EXCEPTION 'document_limit'; END IF;
      IF p_payload->>'purpose' NOT IN ('dossier','nav','issuer_pack') THEN RAISE EXCEPTION 'document_purpose'; END IF;
      v_document := jsonb_build_object('id',p_payload->>'id','name',p_payload->>'name',
        'purpose',p_payload->>'purpose','contentHash',p_payload->>'contentHash','format',p_payload->>'format');
      INSERT INTO public.agentic_issuer_documents VALUES(p_tenant,p_asset,(p_payload->>'id')::uuid,
        decode(p_payload->>'content','base64'),v_document);
      next_record := next_record || jsonb_build_object('documents',(current_record->'documents') || jsonb_build_array(v_document));
      IF p_payload->>'purpose'='dossier' THEN
        -- Existing asset repository SQL enforces scope, unreviewed draft, author and version CAS.
        PERFORM public.agentic_asset_access('create',p_tenant,p_asset,(p_payload->'asset'->>'version')::integer,
          (SELECT w FROM unnest(p_wallets) w WHERE EXISTS (SELECT 1 FROM public.orgs o WHERE o.id=p_tenant AND lower(o.owner_wallet)=w)
            OR EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id=p_tenant AND lower(m.wallet)=w AND m.status='active') LIMIT 1),p_payload->'asset');
        next_record := next_record || jsonb_build_object('dossier',p_payload->'asset','questions',p_payload->'questions');
      END IF;
    ELSIF p_operation='answer' THEN
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(current_record->'questions') q WHERE q->>'id'=p_payload->>'question') THEN
        RAISE EXCEPTION 'question_missing';
      END IF;
      next_record := next_record || jsonb_build_object('questions',(SELECT jsonb_agg(CASE WHEN q->>'id'=p_payload->>'question'
        THEN q || jsonb_build_object('answer',p_payload->>'value') ELSE q END) FROM jsonb_array_elements(current_record->'questions') q));
    ELSIF p_operation='review' THEN
      IF NOT p_admin THEN RAISE EXCEPTION 'issuer_access_denied' USING ERRCODE='42501'; END IF;
      IF p_payload->>'decision' NOT IN ('approve','return') THEN RAISE EXCEPTION 'invalid_decision'; END IF;
      IF p_payload->>'decision'='approve' AND (current_record->'dossier' IS NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(current_record->'questions') q WHERE coalesce(q->>'answer','')='')) THEN
        RAISE EXCEPTION 'unanswered_questions';
      END IF;
      next_record := next_record || jsonb_build_object('status',CASE WHEN p_payload->>'decision'='approve' THEN 'approved' ELSE 'returned' END,
        'review',jsonb_build_object('decision',p_payload->>'decision','note',p_payload->>'note','reviewer',p_actor));
    ELSE RAISE EXCEPTION 'invalid_operation';
    END IF;
    UPDATE public.agentic_issuer_flows SET payload=next_record,revision=v_revision+1 WHERE tenant_id=p_tenant AND asset_id=p_asset;
  END IF;
  -- Journal event and projection commit atomically. Document contents never enter the global journal.
  PERFORM public.agentic_ops_append(p_payload->'event',p_payload->>'eventDigest');
  RETURN next_record;
END;
$$;
REVOKE ALL ON FUNCTION public.agentic_issuer_access(text,uuid,text,text[],boolean,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agentic_issuer_access(text,uuid,text,text[],boolean,text,jsonb) TO service_role;
COMMIT;
