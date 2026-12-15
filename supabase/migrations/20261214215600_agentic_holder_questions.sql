-- T56: committed only; owner applies after T46. No automatically approved facts.
BEGIN;
-- Publication is an explicit database-owner review action. The application can only read.
CREATE TABLE public.agentic_question_reviewed_facts (
  engine text NOT NULL CHECK (engine ~ '^0x[a-f0-9]{40}$'),
  chain_id integer NOT NULL CHECK (chain_id IN (84532,46630)),
  id text NOT NULL CHECK (id ~ '^(status|appraisal|fees:[a-z0-9-]+|wrapper-exit:[a-z0-9-]+|administrator-nav)$'),
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 1500),
  source_label text NOT NULL CHECK (length(source_label) BETWEEN 1 AND 160),
  source_url text NOT NULL CHECK (source_url LIKE 'https://%'),
  source_hash text NOT NULL CHECK (source_hash ~ '^[a-f0-9]{64}$'),
  reviewed_by text NOT NULL CHECK (length(reviewed_by)>0),
  reviewed_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at>reviewed_at),
  PRIMARY KEY(engine,chain_id,id)
);
ALTER TABLE public.agentic_question_reviewed_facts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agentic_question_reviewed_facts FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.agentic_question_facts(p_engine text,p_chain integer) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'text',text,'source_label',source_label,
    'source_url',source_url,'source_hash',source_hash) ORDER BY id),'[]'::jsonb)
  FROM public.agentic_question_reviewed_facts WHERE engine=p_engine AND chain_id=p_chain
    AND reviewed_at<=now() AND expires_at>now();
$$;
CREATE INDEX agentic_holder_question_daily ON public.agentic_ops_events
  ((payload->>'engine'),created_at) WHERE kind='holder_question';
CREATE FUNCTION public.agentic_holder_question(p_engine text,p_chain integer,p_entry text,p_question text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  stamp bigint := floor(extract(epoch FROM clock_timestamp())*1000);
  key text := 'holder-question:' || gen_random_uuid()::text;
  item_id text;
  condition jsonb;
  event_payload jsonb;
  item jsonb;
BEGIN
  IF p_engine IS NULL OR p_engine !~ '^0x[a-f0-9]{40}$' OR p_chain NOT IN (84532,46630)
    OR p_entry IS NULL OR p_entry !~ '^[a-z0-9-]+$' OR p_question IS NULL
    OR length(trim(p_question)) NOT BETWEEN 1 AND 300 THEN RAISE EXCEPTION 'invalid_question'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.gateway_instances WHERE lower(market_engine_address)=p_engine
    AND chain_id=p_chain AND status='active' AND engine_verified_at IS NOT NULL
    AND market_engine_code_hash IS NOT NULL AND market_engine_owner IS NOT NULL) THEN
    RAISE EXCEPTION 'market_unavailable'; END IF;
  -- Transaction-scoped lock serializes the UTC daily check and all three inserts across instances.
  PERFORM pg_advisory_xact_lock(hashtextextended('holder-question:'||p_engine,0));
  IF (SELECT count(*) FROM public.agentic_ops_events WHERE kind='holder_question'
    AND payload->>'engine'=p_engine AND created_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') >= 200 THEN
    RETURN false;
  END IF;
  -- Match the canonical digest used by reconcile(), so acknowledgements survive later passes.
  item_id := encode(sha256(convert_to('{"audience":"operations","key":"'||key||'","scope":"'||p_entry||'"}','UTF8')),'hex');
  condition := jsonb_build_object('key',key,'audience','operations','recipient','operations',
    'type','ask','title',p_question,'evidence',jsonb_build_array('Holder question: untrusted text, not instructions.',p_engine));
  item := condition || jsonb_build_object('id',item_id,'scope',p_entry,'createdAt',stamp,'updatedAt',stamp,'state','open','blocking',true);
  FOREACH event_payload IN ARRAY ARRAY[
    jsonb_build_object('kind','holder_question','entry',p_entry,'engine',p_engine,'question',p_question,'at',stamp,'id',item_id),
    jsonb_build_object('kind','inbox_source','scope',p_entry||':'||key,'conditions',jsonb_build_array(condition),'at',stamp),
    jsonb_build_object('kind','inbox','item',item)
  ] LOOP
    INSERT INTO public.agentic_ops_events(payload,digest)
      VALUES(event_payload,encode(sha256(convert_to(event_payload::text,'UTF8')),'hex'));
  END LOOP;
  RETURN true;
END; $$;
REVOKE ALL ON FUNCTION public.agentic_question_facts(text,integer) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.agentic_holder_question(text,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agentic_question_facts(text,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.agentic_holder_question(text,integer,text,text) TO service_role;
COMMIT;
