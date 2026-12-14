import { it, test, describe } from 'vitest'
import { unavailableEvalInputs } from '../../lib/agentic/source-cache'
const missing = await unavailableEvalInputs()
if (missing.length) process.stderr.write(`SKIP: ${missing.length} source cache files or private development keys missing. Run node scripts/agentic/fetch-sources.mjs for sources; development answer keys are not distributed. Document-dependent suite not run.\n`)
function withSources<T extends typeof it | typeof describe>(api: T): T {
  const selected = missing.length ? api.skip : api
  // Proxy a plain function, not Vitest's chain object (which has immutable symbol properties).
  const callable = (...args: unknown[]) => Reflect.apply(selected, selected, args)
  return new Proxy(callable, {
    get(_target, key) {
      if (key === 'skipIf') return (condition: unknown) => api.skipIf(!!condition || missing.length > 0)
      const value = Reflect.get(selected, key, selected)
      return typeof value === 'function' ? value.bind(selected) : value
    },
  }) as T
}
export const sourceIt = withSources(it)
export const sourceTest = withSources(test)
export const sourceDescribe = withSources(describe)
