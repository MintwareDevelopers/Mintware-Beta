import { randomUUID } from 'node:crypto'
import { getServiceClient } from '@/lib/web2/supabase'
import { digest } from '../ops/store'
import { sha256 } from '../sources'
import { Command, Scope, type IssuerRecord } from './model'
import type { IssuerIdentity } from './access'
import { intakeDossier } from './dossier'
import type { JournalRpc } from '../ops/supabase-store'
/** Explicit verified identity. No public generic RPC proxy and no file fallback. */
export function issuerRepository(identity: IssuerIdentity, rpc: JournalRpc = (name, args) => getServiceClient().rpc(name, args)) {
  async function call(operation: string, scope?: unknown, payload: unknown = null) {
    const parsed = scope === undefined ? null : Scope.parse(scope)
    const result = await rpc('agentic_issuer_access', { p_operation: operation, p_tenant: parsed?.tenantId ?? null,
      p_asset: parsed?.assetId ?? null, p_wallets: identity.wallets, p_admin: identity.admin, p_actor: identity.userId, p_payload: payload })
    if (result.error) throw Error('issuer_access_denied')
    return result.data
  }
  return {
    document: async (scope: unknown, id: string) => await call('document', scope, { id }) as { content: string; name: string; format: string } | null,
    list: async () => await call('list') as IssuerRecord[],
    authorize: async (scope: unknown) => { await call('authorize', scope) },
    async execute(scope: unknown, input: unknown): Promise<IssuerRecord | null> {
      const s = Scope.parse(scope), command = Command.parse(input)
      if (command.action === 'read') return await call('read', s) as IssuerRecord | null
      // Authorization precedes parsing documents or generating artifacts.
      if (command.action !== 'upload') await call('authorize', s)
      let payload: Record<string, unknown> = { ...command }
      if (command.action === 'upload') {
        const current = await call('read', s) as IssuerRecord | null
        if (!current || current.revision !== command.revision) throw Error('issuer_revision_conflict')
        const bytes = Buffer.from(command.content, 'base64')
        if (!bytes.length || bytes.length > 128000 || bytes.toString('base64') !== command.content) throw Error('invalid_document')
        const id = randomUUID()
        payload = { ...command, id, contentHash: sha256(bytes) }
        if (command.purpose === 'dossier') Object.assign(payload, await intakeDossier(current, bytes, command.format, id, command.instrument))
      }
      const event = { kind: 'issuer_change', ...s, action: command.action, actor: identity.userId,
        id: randomUUID(), createdAt: new Date().toISOString() }
      return await call(command.action, s, { ...payload, event, eventDigest: digest(event) }) as IssuerRecord
    },
  }
}
