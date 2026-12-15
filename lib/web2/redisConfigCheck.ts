/** Pure diagnostics only: does not construct Redis or change runtime acceptance. */
export function checkRedisUrl(url: string | undefined) {
  let parses = false
  let upstashHost = false
  try {
    const parsed = new URL(url ?? '')
    parses = true
    upstashHost = parsed.hostname.endsWith('.upstash.io')
  } catch { /* Never expose URL parser errors (they can contain the input). */ }
  return { present: Boolean(url), https: Boolean(url?.startsWith('https://')), parses, upstashHost }
}

export function redisUrlFailure(url: string | undefined): string | null {
  const check = checkRedisUrl(url)
  if (!check.present) return 'missing URL'
  if (!check.https) return 'not https'
  if (!check.parses) return 'unparseable URL'
  return null
}
