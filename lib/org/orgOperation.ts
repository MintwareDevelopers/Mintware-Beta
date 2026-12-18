// Canonical signed operation for the org routes (self-audit PLATFORM-01).
//
// The org helper used to sign only `{action, issuedAt}`, so a signature proved "this wallet did SOMETHING
// with this action tag recently" — not which org, which method or which payload. This module is the ONE
// builder both sides use: the client (lib/org/signedFetch.ts) signs `buildOrgOperationMessage(...)`, and
// each /api/orgs/[id]/* route rebuilds the exact same string from the request it actually received
// (its own path, method, action, the body minus the auth fields) and strict-compares before acting.
// createHandler has already recovered the signer over `authMessage` and checked `action` + `issuedAt`;
// equality here extends that signature to the whole operation.
//
// Stateless by design: there is no durable one-time nonce (that needs a table — follow-up). Writes get a
// short expiry plus a per-instance replay guard; reads get the expiry only.

import { keccak256, stringToBytes } from 'viem'

export const ORG_OP_DOMAIN = 'mintware-org-op'
export const ORG_OP_VERSION = 1
/** Signed operations expire this long after issuedAt (tighter than createHandler's 15-min window). */
export const ORG_OP_TTL_MS = 5 * 60_000

/** Body fields that carry the proof itself, never part of the signed payload. */
const AUTH_FIELDS = new Set(['address', 'issuedAt', 'authMessage', 'authSignature'])

/** JSON-roundtrip (drops undefined exactly as the wire does) then sort object keys recursively. */
export function canonicalJson(value: unknown): string {
  const wire = value === undefined ? null : JSON.parse(JSON.stringify(value))
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort)
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {}
      for (const k of Object.keys(v as Record<string, unknown>).sort()) out[k] = sort((v as Record<string, unknown>)[k])
      return out
    }
    return v
  }
  return JSON.stringify(sort(wire))
}

export function orgPayloadHash(payload: Record<string, unknown> | undefined): string {
  const clean: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(payload ?? {})) if (!AUTH_FIELDS.has(k)) clean[k] = v
  return keccak256(stringToBytes(canonicalJson(clean)))
}

export type OrgOperation = {
  action: string
  method: 'POST' | 'PATCH'
  /** The request path, e.g. `/api/orgs/<orgId>/members` — carries the org id and the route. */
  path: string
  address: string
  payload?: Record<string, unknown>
  issuedAt: number
}

/** The exact string the wallet signs. Fixed key order; both client and server call this. */
export function buildOrgOperationMessage(op: OrgOperation): string {
  return JSON.stringify({
    domain: ORG_OP_DOMAIN,
    v: ORG_OP_VERSION,
    action: op.action,
    method: op.method,
    path: op.path,
    address: op.address.toLowerCase(),
    payloadHash: orgPayloadHash(op.payload),
    issuedAt: op.issuedAt,
    expiresAt: op.issuedAt + ORG_OP_TTL_MS,
  })
}

// Per-instance replay guard for writes (best effort — not a substitute for a durable nonce table).
const usedWriteSigs = new Map<string, number>()
const USED_MAX = 10_000

export type OrgOperationCheck = { ok: true } | { ok: false; status: number; code: string; error: string }

/**
 * Server side. Rebuild the operation from what the route actually received and strict-compare it to
 * the signed `authMessage`. Call this FIRST inside every signed /api/orgs/[id]/* handler, before any
 * read of org data or any mutation.
 */
export async function verifyOrgOperation(
  req: Request,
  expected: { action: string; method: 'POST' | 'PATCH'; path: string; write: boolean },
  now: number = Date.now(),
): Promise<OrgOperationCheck> {
  const fail = (code: string, error = 'Authorization payload mismatch'): OrgOperationCheck => ({ ok: false, status: 401, code, error })
  let body: Record<string, unknown>
  try {
    body = await req.clone().json()
  } catch {
    return fail('AUTH_MALFORMED', 'Invalid JSON')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return fail('AUTH_MALFORMED', 'Invalid JSON')
  const { authMessage, authSignature, issuedAt, address } = body
  if (typeof authMessage !== 'string' || typeof authSignature !== 'string' || typeof issuedAt !== 'number' || typeof address !== 'string')
    return fail('AUTH_REQUIRED', 'Signed authorization required')
  if (req.method !== expected.method) return fail('AUTH_MISMATCH')

  const rebuilt = buildOrgOperationMessage({
    action: expected.action,
    method: expected.method,
    path: expected.path,
    address,
    payload: body,
    issuedAt,
  })
  if (rebuilt !== authMessage) return fail('AUTH_MISMATCH')
  if (now > issuedAt + ORG_OP_TTL_MS) return fail('AUTH_EXPIRED', 'Authorization expired')

  if (expected.write) {
    // Keyed on the signed message, not the signature bytes (a malleated signature must not bypass it).
    const key = authMessage
    for (const [k, exp] of usedWriteSigs) if (exp < now) usedWriteSigs.delete(k)
    if (usedWriteSigs.has(key)) return fail('AUTH_REPLAYED', 'Authorization already used')
    usedWriteSigs.set(key, issuedAt + ORG_OP_TTL_MS)
    while (usedWriteSigs.size > USED_MAX) {
      const oldest = usedWriteSigs.keys().next().value
      if (oldest === undefined) break
      usedWriteSigs.delete(oldest)
    }
  }
  return { ok: true }
}

/** Test hook. */
export function __resetOrgOperationReplayGuard() {
  usedWriteSigs.clear()
}

/**
 * Route convenience: returns an error response to send (via the route's own `ctx.json`), or null when
 * the signed operation matches this request exactly.
 */
export async function orgOperationGuard<R>(
  req: Request,
  json: (data: unknown, status: number) => R,
  expected: { action: string; method: 'POST' | 'PATCH'; path: string; write: boolean },
): Promise<R | null> {
  const check = await verifyOrgOperation(req, expected)
  if (check.ok) return null
  return json({ success: false, error: check.error, code: check.code }, check.status)
}
