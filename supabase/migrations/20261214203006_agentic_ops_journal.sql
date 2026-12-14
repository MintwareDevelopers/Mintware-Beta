-- T46: committed only. Owner rollout: code -> migration -> AGENTIC_STORE=supabase.
BEGIN;
CREATE TABLE public.agentic_ops_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  entry text GENERATED ALWAYS AS (coalesce(payload->>'entry', payload->'item'->>'scope',
    split_part(payload->>'scope', ':', 1))) STORED,
  skill text GENERATED ALWAYS AS (payload->>'skill') STORED,
  kind text GENERATED ALWAYS AS (payload->>'kind') STORED NOT NULL,
  run_id text GENERATED ALWAYS AS (coalesce(payload->>'runId',
    CASE WHEN payload->>'kind'='supervisor_run' THEN payload->>'id' END)) STORED,
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[a-f0-9]{64}$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload)='object'
    AND length(payload->>'kind') BETWEEN 1 AND 100
    AND octet_length(payload::text)<=262144)
);
CREATE INDEX agentic_ops_entry_created ON public.agentic_ops_events(entry,created_at);
CREATE INDEX agentic_ops_run ON public.agentic_ops_events(run_id);
CREATE INDEX agentic_ops_created ON public.agentic_ops_events(created_at);
CREATE INDEX agentic_ops_projection ON public.agentic_ops_events(kind,
  (coalesce(payload->'item'->>'id',payload->>'scope',payload->>'week',payload->>'id',entry)),sequence DESC);
ALTER TABLE public.agentic_ops_events ENABLE ROW LEVEL SECURITY;
-- No policies; no direct table/sequence access, even for the service role.
REVOKE ALL ON public.agentic_ops_events FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.agentic_ops_events_sequence_seq FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.agentic_ops_immutable() RETURNS trigger
LANGUAGE plpgsql SET search_path='' AS $$
BEGIN RAISE EXCEPTION 'Agentic ops events are append-only'; END; $$;
CREATE TRIGGER agentic_ops_immutable BEFORE UPDATE OR DELETE ON public.agentic_ops_events
  FOR EACH ROW EXECUTE FUNCTION public.agentic_ops_immutable();
REVOKE ALL ON FUNCTION public.agentic_ops_immutable() FROM PUBLIC,anon,authenticated,service_role;

-- Backend-only RPCs. SECURITY DEFINER is intentional: callers have no direct table grants.
CREATE FUNCTION public.agentic_ops_append(p_payload jsonb,p_digest text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF p_payload IS NULL OR p_payload->>'kind' IS NULL OR p_payload->>'kind' LIKE '\_journal\_%' THEN
    RAISE EXCEPTION 'agentic_event_invalid';
  END IF;
  INSERT INTO public.agentic_ops_events(payload,digest) VALUES(p_payload,p_digest)
    ON CONFLICT(digest) DO NOTHING;
  IF EXISTS(SELECT 1 FROM public.agentic_ops_events WHERE digest=p_digest AND payload<>p_payload) THEN
    RAISE EXCEPTION 'agentic_digest_conflict';
  END IF;
END; $$;

-- Cross-process locks are also append-only. No expiry: a killed writer requires explicit
-- operator recovery after proving it stopped (release with the recorded token). Never steal.
CREATE FUNCTION public.agentic_ops_lock(p_key text,p_token uuid,p_release boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE previous jsonb; event jsonb;
BEGIN
  IF p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 200 OR p_token IS NULL OR p_release IS NULL THEN
    RAISE EXCEPTION 'agentic_lock_invalid';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('agentic-ops:' || p_key,0));
  SELECT payload INTO previous FROM public.agentic_ops_events
    WHERE kind='_journal_lock' AND payload->>'scope'=p_key ORDER BY sequence DESC LIMIT 1;
  IF p_release THEN
    IF previous->>'token' IS DISTINCT FROM p_token::text THEN RAISE EXCEPTION 'agentic_lock_token_mismatch'; END IF;
    IF previous->>'released'='true' THEN RETURN; END IF;
  ELSIF previous->>'released'='false' THEN
    IF previous->>'token'=p_token::text THEN RETURN; END IF;
    RAISE EXCEPTION 'cycle_locked_manual_recovery_required';
  END IF;
  event := jsonb_build_object('kind','_journal_lock','scope',p_key,'token',p_token,'released',p_release);
  INSERT INTO public.agentic_ops_events(payload,digest)
    VALUES(event,replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-',''));
END; $$;

-- Always bounded. Recent history plus the latest projection inputs, even if older than
-- the requested window. Overflow is an error, never an incomplete inbox presented as truth.
CREATE FUNCTION public.agentic_ops_entries(p_latest_runs integer DEFAULT 100,p_since timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE result jsonb; n integer; bytes bigint; ids bigint[];
BEGIN
  IF p_latest_runs IS NULL OR p_latest_runs NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'agentic_read_limit_invalid';
  END IF;
  WITH latest_runs AS (
    SELECT run_id FROM public.agentic_ops_events WHERE run_id IS NOT NULL
    GROUP BY run_id ORDER BY max(sequence) DESC LIMIT p_latest_runs
  ), state AS (
    SELECT DISTINCT ON (kind,coalesce(payload->'item'->>'id',payload->>'scope',payload->>'week',payload->>'id',entry),skill) sequence
    FROM public.agentic_ops_events
    WHERE kind IN ('inbox','inbox_source','supervisor_skill','weekly_measures','human_action')
    ORDER BY kind,coalesce(payload->'item'->>'id',payload->>'scope',payload->>'week',payload->>'id',entry),skill,sequence DESC
  ), first_projection AS (
    -- Map insertion order is observable in the existing local projection/reconciler.
    SELECT min(sequence) AS sequence FROM public.agentic_ops_events
    WHERE kind IN ('inbox','inbox_source')
    GROUP BY kind,coalesce(payload->'item'->>'id',payload->>'scope')
  ), selected AS (
    SELECT sequence,payload FROM public.agentic_ops_events
    WHERE kind<>'_journal_lock' AND (
      sequence IN (SELECT sequence FROM state UNION SELECT sequence FROM first_projection)
      OR (p_since IS NOT NULL AND created_at>=p_since)
      OR (p_since IS NULL AND (run_id IN (SELECT run_id FROM latest_runs)
        OR (run_id IS NULL AND created_at>=clock_timestamp()-interval '14 days'))))
    ORDER BY sequence LIMIT 5001
  ) SELECT count(*),coalesce(sum(octet_length(payload::text)),0),array_agg(sequence)
    INTO n,bytes,ids FROM selected;
  IF n>5000 OR bytes>8388608 THEN RAISE EXCEPTION 'agentic_read_window_exceeded'; END IF;
  SELECT jsonb_agg(payload ORDER BY sequence) INTO result
    FROM public.agentic_ops_events WHERE sequence=ANY(ids);
  RETURN coalesce(result,'[]'::jsonb);
END; $$;
REVOKE ALL ON FUNCTION public.agentic_ops_append(jsonb,text),public.agentic_ops_lock(text,uuid,boolean),
  public.agentic_ops_entries(integer,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agentic_ops_append(jsonb,text),public.agentic_ops_lock(text,uuid,boolean),
  public.agentic_ops_entries(integer,timestamptz) TO service_role;
COMMIT;
