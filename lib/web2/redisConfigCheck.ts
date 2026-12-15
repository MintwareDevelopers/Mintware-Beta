/** Accepts what people actually paste: surrounding whitespace or quotes, and a bare Upstash hostname.
 * Anything else that is not a plain https origin (e.g. a redis:// connection string) is rejected. */
export function normalizeRedisRestUrl(raw: string | undefined): string | null {
  let value = (raw ?? '').trim().replace(/^(["'])(.*)\1$/, '$2').trim()
  if (/^[a-z0-9-]+\.upstash\.io\/?$/i.test(value)) value = `https://${value}`
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
      ? url.origin : null
  } catch { return null } // Never expose URL parser errors (they can contain the input).
}

/** Pure diagnostics only: does not construct Redis. Callers pass the normalized URL when there is one. */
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
