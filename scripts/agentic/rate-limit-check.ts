import { pathToFileURL } from 'node:url'
import { checkRedisUrl, normalizeRedisRestUrl } from '../../lib/web2/redisConfigCheck'

export function rateLimitCheck(env: Record<string, string | undefined>, write: (line: string) => void): number {
  // Match getRedis's nullish precedence, including empty values and independent token fallback.
  const urlKey = ['UPSTASH_REDIS_REST_URL', 'KV_REST_API_URL', 'STORAGE_REST_API_URL']
    .find((key) => env[key] !== undefined)
  const token = env.UPSTASH_REDIS_REST_TOKEN ?? env.KV_REST_API_TOKEN ?? env.STORAGE_REST_API_TOKEN
  const raw = urlKey ? env[urlKey] : undefined
  const check = checkRedisUrl(normalizeRedisRestUrl(raw) ?? raw)
  write(`URL variable: ${urlKey ?? 'none'}`)
  write(`URL: ${check.present ? 'present' : 'absent'}`)
  write(`starts with https://: ${check.https ? 'yes' : 'no'}`)
  write(`parses as URL: ${check.parses ? 'yes' : 'no'}`)
  write(`host ends with .upstash.io: ${check.upstashHost ? 'yes' : 'no'}`)
  write(`token: ${token ? 'present' : 'absent'}`)
  const configured = Object.values(check).every(Boolean) && Boolean(token)
  write(configured ? 'Configuration checks passed; confirm ACTIVE in the runtime boot log (no network probe).' : 'INACTIVE — configuration checks failed')
  return configured ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = rateLimitCheck(process.env, console.log)
}
