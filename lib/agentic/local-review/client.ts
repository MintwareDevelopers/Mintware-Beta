import pg from 'pg'
import { localReviewSession } from './session'

/** Same service-role SQL RPCs as production; no table writes or arbitrary SQL from requests. */
export async function localReviewClient(host: string) {
  const session = await localReviewSession(host)
  if (!session) throw Error('local_review_unavailable')
  return {
    async rpc(name: 'agentic_fact_access' | 'agentic_monitor_worker', args: Record<string, unknown>) {
      const client = new pg.Client({ connectionString: session.databaseUrl, connectionTimeoutMillis: 2000 })
      try {
        await client.connect()
        const marker = await client.query('SELECT nonce FROM agentic_local_session WHERE singleton = true')
        if (marker.rows[0]?.nonce !== session.nonce) throw Error('local_database_session_mismatch')
        await client.query('SET ROLE service_role')
        const result = name === 'agentic_fact_access'
          ? await client.query('SELECT public.agentic_fact_access($1,$2,$3,$4,$5,$6,$7) AS value',
            [args.p_operation, args.p_tenant, args.p_asset, args.p_version, args.p_actor, args.p_payload ?? null, args.p_expected ?? null])
          : await client.query('SELECT public.agentic_monitor_worker($1,$2) AS value', [args.p_tenant, args.p_chain])
        return { data: result.rows[0].value, error: null }
      } catch (error) { return { data: null, error } }
      finally { await client.end() }
    },
  }
}
