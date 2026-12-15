-- Public status reports what matters to a visitor. Run after the code that accepts 'depth_limited' ships.
--  * A prepared action awaiting a signature is routine, not an issue.
--  * Background history scans (servicing/credit) no longer mark price or appraisal checks as an issue;
--    anything they escalate still counts through the inbox.
--  * A pool too small to deploy into is stated plainly as 'depth_limited', not as a review.
BEGIN;
CREATE OR REPLACE FUNCTION public.agentic_public_status()
RETURNS TABLE(engine text, chain_id integer, checked_at timestamptz, status text,
  issue_code text, open_escalations integer, appraisal_age_secs double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  WITH latest AS (
    SELECT DISTINCT ON (lower(e.payload->>'engine'), e.payload->>'chainId', e.skill)
      lower(e.payload->>'engine') AS engine, (e.payload->>'chainId')::integer AS chain_id,
      e.entry, e.skill, e.payload,
      CASE WHEN e.payload->>'finishedAt' ~ '^[0-9]{1,13}$'
        THEN to_timestamp((e.payload->>'finishedAt')::double precision / 1000) END AS checked_at
    FROM public.agentic_ops_events e
    WHERE e.kind='supervisor_skill' AND e.payload->>'publicObservation'='true'
      AND e.payload->>'engine' ~ '^0x[0-9a-fA-F]{40}$'
      AND e.payload->>'chainId' IN ('84532','46630')
    ORDER BY lower(e.payload->>'engine'), e.payload->>'chainId', e.skill, e.sequence DESC
  ), inbox AS (
    SELECT DISTINCT ON (e.payload->'item'->>'id') e.payload->'item' AS item
    FROM public.agentic_ops_events e WHERE e.kind='inbox'
    ORDER BY e.payload->'item'->>'id', e.sequence DESC
  ), primary_checks AS (
    -- Servicing/credit activity cannot freshen a price/appraisal observation.
    SELECT l.*, l.payload->'evidence'->'snapshot' AS snapshot
    FROM latest l WHERE l.skill IN ('ops','appraisal')
  ), projection AS (
    SELECT p.*,
      (SELECT min(l.checked_at) FROM latest l
        WHERE l.engine=p.engine AND l.chain_id=p.chain_id AND l.skill IN ('ops','monitor','appraisal')) AS oldest_check,
      (SELECT count(*)::integer FROM inbox i WHERE i.item->>'scope'=p.entry
        AND i.item->>'state' IN ('open','acknowledged') AND i.item->>'type'='escalation'
        AND i.item->>'key' IS DISTINCT FROM 'rebalance_swap_exceeds_slippage') AS escalations,
      EXISTS (SELECT 1 FROM inbox i WHERE i.item->>'scope'=p.entry
        AND i.item->>'state' IN ('open','acknowledged') AND i.item->>'type' IN ('ask','escalation')
        AND i.item->>'key' IS DISTINCT FROM 'rebalance_swap_exceeds_slippage') AS pending,
      EXISTS (SELECT 1 FROM inbox i WHERE i.item->>'scope'=p.entry
        AND i.item->>'state' IN ('open','acknowledged')
        AND i.item->>'key'='rebalance_swap_exceeds_slippage') AS depth_limited,
      EXISTS (SELECT 1 FROM latest l WHERE l.engine=p.engine AND l.chain_id=p.chain_id
        AND l.skill IN ('ops','monitor','appraisal')
        AND (l.payload->>'status' IS DISTINCT FROM 'ok' OR l.payload->>'complete' IS DISTINCT FROM 'true'
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(l.payload->'conditions')='array' THEN l.payload->'conditions' ELSE '[]'::jsonb END) c
            WHERE c->>'type' IN ('ask','escalation')
              AND c->>'key' IS DISTINCT FROM 'rebalance_swap_exceeds_slippage'))) AS issue,
      EXISTS (SELECT 1 FROM latest l WHERE l.engine=p.engine AND l.chain_id=p.chain_id
        AND l.skill IN ('ops','monitor','appraisal') AND (l.checked_at IS NULL OR l.checked_at>now())) AS invalid_time
    FROM primary_checks p
  )
  SELECT p.engine, p.chain_id, p.oldest_check,
    CASE WHEN p.invalid_time OR p.oldest_check IS NULL OR p.oldest_check<now()-interval '26 hours' THEN 'paused'
      WHEN p.issue OR p.pending THEN 'issue'
      WHEN p.skill='ops' AND p.snapshot->>'spotQuote' ~ '^[0-9]{1,78}$'
        AND p.snapshot->>'markQuote' ~ '^[0-9]{1,78}$' AND p.snapshot->>'bandBps' ~ '^[0-9]{1,5}$'
      THEN CASE WHEN (p.snapshot->>'spotQuote')::numeric>0 AND (p.snapshot->>'markQuote')::numeric>0
        AND abs((p.snapshot->>'spotQuote')::numeric-(p.snapshot->>'markQuote')::numeric)
          <= trunc((p.snapshot->>'markQuote')::numeric*(p.snapshot->>'bandBps')::numeric/10000)
        THEN 'price_within_limits' ELSE 'issue' END
      ELSE 'ok' END,
    CASE WHEN p.issue OR p.pending THEN
      CASE WHEN p.skill='appraisal' THEN 'appraisal_refresh'
        WHEN p.payload->>'status' IS DISTINCT FROM 'ok' OR EXISTS (
          SELECT 1 FROM latest l CROSS JOIN LATERAL jsonb_array_elements(
            CASE WHEN jsonb_typeof(l.payload->'conditions')='array' THEN l.payload->'conditions' ELSE '[]'::jsonb END) c
          WHERE l.engine=p.engine AND l.chain_id=p.chain_id AND c->>'key' IN
            ('pool_mark_deviation','mark_or_nav_unavailable','sequencer_unavailable','engine_paused','engine_inactive'))
        THEN 'price_check_paused' ELSE 'review_pending' END
      WHEN p.depth_limited THEN 'depth_limited'
      ELSE NULL END,
    p.escalations,
    CASE WHEN p.skill='appraisal' AND p.snapshot->>'observedAt' ~ '^[0-9]{1,10}$'
      THEN CASE WHEN (p.snapshot->>'observedAt')::double precision>0
        AND (p.snapshot->>'observedAt')::double precision<=extract(epoch FROM p.oldest_check)
        THEN extract(epoch FROM p.oldest_check)::double precision-(p.snapshot->>'observedAt')::double precision END
      ELSE NULL END
  FROM projection p;
$$;
REVOKE ALL ON FUNCTION public.agentic_public_status() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.agentic_public_status() TO service_role;
COMMIT;
