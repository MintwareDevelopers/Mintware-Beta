// Thin client helper for the org routes' signed-message auth. Signs the canonical org operation
// (lib/org/orgOperation.ts — action, method, path incl. org id, signer, payload hash, issuedAt/expiry)
// and posts `{...payload, address, issuedAt, authMessage, authSignature}`. createHandler checks the
// signature, action and issuedAt; the /api/orgs/[id]/* routes additionally rebuild this exact message
// from what they received (verifyOrgOperation) so a signature for one operation can't be reused for
// another. Reuse across the org action pages so none reinvent the plumbing.

import { buildOrgOperationMessage } from '@/lib/org/orgOperation'

export async function signedOrgFetch(opts: {
  path: string
  action: string
  method?: 'POST' | 'PATCH'
  payload?: Record<string, unknown>
  address: string
  signMessageAsync: (args: { message: string }) => Promise<string>
}): Promise<Response> {
  const issuedAt = Date.now()
  const method = opts.method ?? 'POST'
  const authMessage = buildOrgOperationMessage({
    action: opts.action,
    method,
    path: opts.path,
    address: opts.address,
    payload: opts.payload,
    issuedAt,
  })
  const authSignature = await opts.signMessageAsync({ message: authMessage })
  return fetch(opts.path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...(opts.payload ?? {}), address: opts.address, issuedAt, authMessage, authSignature }),
  })
}
