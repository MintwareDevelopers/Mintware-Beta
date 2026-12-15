import { AsyncLocalStorage } from 'node:async_hooks'
import { registerExecutionHooks } from '../rpc'

export type Execution = { signal: AbortSignal; deadline: number; message: string }
const execution = new AsyncLocalStorage<Execution>()
export const currentExecution = () => execution.getStore()
export function checkDeadline() {
  const scope = execution.getStore()
  if (scope && (scope.signal.aborted || Date.now() >= scope.deadline)) throw Error(scope.message)
}
registerExecutionHooks({ current: currentExecution, check: checkDeadline })
/** Await cancellation and cleanup; never detach a writer from the lock that owns it. */
export async function inProcessBudget<T>(run: () => Promise<T>, budget: number, message: string): Promise<T> {
  const parent = execution.getStore()
  const deadline = Math.min(Date.now() + budget, parent?.deadline ?? Infinity)
  const controller = new AbortController()
  const abort = () => controller.abort()
  parent?.signal.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(abort, Math.max(0, deadline - Date.now()))
  try {
    return await execution.run({ signal: controller.signal, deadline, message }, async () => {
      checkDeadline()
      try {
        const result = await run()
        checkDeadline()
        return result
      } catch (error) {
        checkDeadline()
        throw error
      }
    })
  } finally {
    controller.abort() // Cancel any sibling reads left by a rejected Promise.all.
    clearTimeout(timer)
    parent?.signal.removeEventListener('abort', abort)
  }
}
/** Check before and after each RPC, including clients supplied by tests. */
export function deadlineClient<T extends object>(client: T): T {
  if (!currentExecution()) return client
  return new Proxy(client, { get(target, property, receiver) {
    const value = Reflect.get(target, property, receiver)
    if (typeof value !== 'function') return value
    return async (...args: unknown[]) => {
      checkDeadline()
      const result = await value.apply(target, args)
      checkDeadline()
      return result
    }
  } })
}

// Legacy injectable runner timeout. Production CLI retains its killable child process.
export async function withServicingBudget<T>(run: () => Promise<T>, budget: number, timeoutMessage = 'servicing_timeout'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([Promise.resolve().then(run), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(timeoutMessage)), budget)
    })])
  } finally { clearTimeout(timer) }
}
export const SERVICING_BUDGET_MS = 20000
