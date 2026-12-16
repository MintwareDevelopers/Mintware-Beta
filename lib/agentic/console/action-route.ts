import { z } from 'zod'
import type { Hex } from 'viem'
import { hostedConsoleSession } from './access'
import { SupabaseOpsStore } from '../ops/supabase-store'
import { SimulationRequest } from './action-model'
import { approveAction, readActions, recordSubmission, simulateAction } from './actions'
const SubmissionRequest = z.object({ txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/) }).strict()
const ApproveRequest = z.object({}).strict()
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
export async function actionRoute(request: Request, context: { params: Promise<{ id: string }> }, operation: 'simulate' | 'submitted' | 'approve') {
  const session = await hostedConsoleSession()
  if (!session) return reply({ error: 'Not found' }, 404)
  if (request.headers.get('origin') !== new URL(request.url).origin) return reply({ error: 'Origin rejected' }, 403)
  const { id } = await context.params
  if (!/^[a-f0-9]{64}$/.test(id)) return reply({ error: 'Not found' }, 404)
  const reader = request.body?.getReader()
  if (!reader) return reply({ error: 'Body required' }, 400)
  const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > 36000) return reply({ error: 'Body too large' }, 413)
      chunks.push(part.value)
    }
  } finally { await reader.cancel() }
  let body: unknown
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return reply({ error: 'Invalid body' }, 400) }
  const parsed = operation === 'simulate' ? SimulationRequest.safeParse(body) : operation === 'approve' ? ApproveRequest.safeParse(body) : SubmissionRequest.safeParse(body)
  if (!parsed.success) return reply({ error: 'Invalid body' }, 400)
  try {
    const store = new SupabaseOpsStore()
    const action = (await readActions(store)).find(a => a.id === id)
    if (!action) return reply({ error: 'Preparation changed or missing; reload review' }, 409)
    // Any listed operator may approve; approveAction itself restricts the target, function and signing wallet.
    if (operation === 'approve') return reply(await approveAction(store, id, session.userId))
    if (!action.transaction || !session.walletAddresses?.some(w => w.toLowerCase() === action.transaction!.from.toLowerCase())) return reply({ error: 'Prepared account must be linked to your admin wallet' }, 403)
    if (operation === 'simulate') return reply(await simulateAction(store, id, SimulationRequest.parse(body)))
    await recordSubmission(store, id, SubmissionRequest.parse(body).txHash as Hex, session.userId, session.walletAddresses)
    return reply({ recorded: true })
  } catch (error) {
    if (operation === 'approve') console.warn(`[console] approval refused: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}`)
    return reply({ error: 'Action unavailable; reload and check wallet, chain, expiry and preparation' }, 409) }
}
