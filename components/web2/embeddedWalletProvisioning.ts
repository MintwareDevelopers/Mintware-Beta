/**
 * Embedded-wallet provisioning guard for PrivySessionBridge (PLATFORM-04).
 *
 * Privy's automatic `createOnLogin` stays OFF (see PRIVY_CONFIG in providers.tsx); the bridge creates the
 * embedded wallet manually. This guard keeps at most ONE create in flight, scopes its state to the
 * authenticated user (a different user — or a logout — starts fresh), and after a failure allows a bounded
 * number of retries with backoff instead of latching for the whole provider lifetime.
 */
export const PROVISION_BACKOFF_MS = [2_000, 5_000, 15_000] as const
export const MAX_PROVISION_ATTEMPTS = PROVISION_BACKOFF_MS.length + 1

type Schedule = (fn: () => void, ms: number) => () => void

export type EmbeddedWalletProvisioner = {
  /** Call whenever the user is authenticated and has no wallet. Starts a create when one is allowed. */
  request(userId: string): void
  /** Call on logout / unauthenticated. Cancels a pending retry; a late result from a stale create is ignored
   * (an in-flight create still blocks a new one until it settles). */
  reset(): void
  dispose(): void
  /** Swap in the latest createWallet (React hook identity can change between renders). */
  setCreateWallet(fn: () => Promise<unknown>): void
  /** Test/diagnostic view. */
  state(): { userId: string | null; inFlight: boolean; attempts: number; settled: boolean; retryPending: boolean }
}

/** "This user already has an embedded wallet" is success, not a failure to retry. */
export function isAlreadyProvisionedError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? '')
  return /already\s+(has|have)\s+an?\s+(embedded\s+)?wallet/i.test(message)
}

export function createEmbeddedWalletProvisioner(options: {
  createWallet: () => Promise<unknown>
  /** Invoked when a backoff elapses; the caller re-runs its effect, which calls request() again if still needed. */
  onRetryDue: () => void
  schedule?: Schedule
  backoffMs?: readonly number[]
}): EmbeddedWalletProvisioner {
  const backoff = options.backoffMs ?? PROVISION_BACKOFF_MS
  const maxAttempts = backoff.length + 1
  const schedule: Schedule =
    options.schedule ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms)
      return () => clearTimeout(timer)
    })

  let generation = 0
  let userId: string | null = null
  let inFlight = false
  let attempts = 0
  let settled = false
  let cancelRetry: (() => void) | null = null
  let createWallet = options.createWallet

  const clearRetry = () => {
    cancelRetry?.()
    cancelRetry = null
  }

  // inFlight deliberately survives reset(): a create started for a previous session still holds the single
  // slot until it settles, so a logout/login (or a React strict-mode remount) can never overlap two creates.
  const reset = () => {
    generation += 1
    clearRetry()
    userId = null
    attempts = 0
    settled = false
  }

  return {
    request(nextUserId: string) {
      if (nextUserId !== userId) {
        reset()
        userId = nextUserId
      }
      if (inFlight || settled || cancelRetry || attempts >= maxAttempts) return
      inFlight = true
      attempts += 1
      const gen = generation
      createWallet()
        .then(() => {
          inFlight = false
          if (gen !== generation) return options.onRetryDue()
          settled = true
        })
        .catch((err) => {
          inFlight = false
          // A stale create (previous user/session) frees the slot; let the caller re-evaluate the current one.
          if (gen !== generation) return options.onRetryDue()
          if (isAlreadyProvisionedError(err)) {
            settled = true
            return
          }
          console.warn('[privy] embedded wallet provisioning failed:', err)
          if (attempts >= maxAttempts) return
          cancelRetry = schedule(() => {
            if (gen !== generation) return
            cancelRetry = null
            options.onRetryDue()
          }, backoff[attempts - 1] ?? backoff[backoff.length - 1])
        })
    },
    reset,
    dispose: reset,
    setCreateWallet(fn) {
      createWallet = fn
    },
    state: () => ({ userId, inFlight, attempts, settled, retryPending: cancelRetry !== null }),
  }
}
