-- T53: preserve alert dedupe/attempt state without changing journal access or bounds.
BEGIN;
CREATE OR REPLACE FUNCTION public.agentic_ops_entries(p_latest_runs integer DEFAULT 100,p_since timestamptz DEFAULT NULL)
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
  ), alert_state AS (
    -- Retain each delivery identity after the normal history window expires.
    SELECT DISTINCT ON (payload->>'itemId',payload->>'alertKind') sequence
    FROM public.agentic_ops_events WHERE kind='alert_delivery'
    ORDER BY payload->>'itemId',payload->>'alertKind',sequence DESC
  ), first_projection AS (
    -- Map insertion order is observable in the existing local projection/reconciler.
    SELECT min(sequence) AS sequence FROM public.agentic_ops_events
    WHERE kind IN ('inbox','inbox_source')
    GROUP BY kind,coalesce(payload->'item'->>'id',payload->>'scope')
  ), selected AS (
    SELECT sequence,payload FROM public.agentic_ops_events
    WHERE kind<>'_journal_lock' AND (
      sequence IN (SELECT sequence FROM state UNION SELECT sequence FROM first_projection UNION SELECT sequence FROM alert_state)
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
