import { hostedConsoleSession } from '@/lib/agentic/console/access'
import { SupabaseOpsStore } from '@/lib/agentic/ops/supabase-store'
import { acknowledge } from '@/lib/agentic/supervisor/inbox'
export const runtime = 'nodejs'
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function POST(request: Request) {
  const session = await hostedConsoleSession()
  if (!session) return reply({ error: 'Not found' }, 404)
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error: 'Origin rejected' }, 403)
  const reader = request.body?.getReader()
  if (!reader) return reply({ error: 'Body required' }, 400)
  const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > 1024) return reply({ error: 'Body too large' }, 413)
      chunks.push(part.value)
    }
  } finally { await reader.cancel() }
  let id: string
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!body || Object.keys(body).length !== 1 || typeof body.id !== 'string' || !/^[a-f0-9]{64}$/.test(body.id)) throw Error('invalid')
    id = body.id
  } catch { return reply({ error: 'Invalid acknowledgement' }, 400) }
  try {
    await acknowledge(new SupabaseOpsStore(), id, Date.now(), session.userId)
    return reply({ acknowledged: true })
  } catch { return reply({ error: 'Acknowledgement unavailable; reload before retrying' }, 409) }
}
