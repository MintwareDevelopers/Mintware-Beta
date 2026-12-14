import { sourceIt as it } from '../../../tests/agentic/source-cache-support'
import { expect } from 'vitest'
import { loadFixture } from './fixtures'
import { testFork } from './fork'
for (const asset of ['paxg', 'synthetic-land-note'])
  it.skipIf(process.env.AGENTIC_ONBOARDING_FORK !== 'true')(
    `${asset}: deploy and verification on our local anvil fork`,
    async (context) => {
      const { evidence } = await loadFixture(asset)
      const result = await testFork(evidence.proposal!, evidence)
      if (result.status === 'not_run') {
        context.skip(result.reason)
        return
      }
      expect(result.status, result.reason).toBe('passed')
    },
    240000,
  )
