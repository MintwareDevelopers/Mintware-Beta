import { defineConfig } from 'vitest/config'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import base from '../../vitest.config'
const order = [
  'lib/agentic/cardops/fork.test.ts',
  'lib/agentic/supervisor/cardops-fork.test.ts',
  'lib/agentic/credit/fork.test.ts',
  'lib/agentic/demo/martelinvest.test.ts',
  'lib/agentic/ops/multi-venue-fork.test.ts',
]
class IsolationOrder extends BaseSequencer {
  async sort(tests: TestSpecification[]) {
    return tests.sort((a, b) => order.findIndex(path => a.moduleId.endsWith(path)) - order.findIndex(path => b.moduleId.endsWith(path)))
  }
}
export default defineConfig({ ...base, test: { ...base.test,
  include: order, fileParallelism: false, sequence: { sequencer: IsolationOrder },
} })
