import { expect, it } from 'vitest'
import { ForkUnavailable, startFork } from '../demo/runtime'
import { chainIds } from '../chains'
it.runIf(process.env.AGENTIC_LOCAL_REVIEW_FORK_TEST === 'true')('starts only a loopback Base Sepolia fork for the local session', async context => {
  let fork: Awaited<ReturnType<typeof startFork>> | undefined
  try {
    fork = await startFork(process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com', 70089821)
    expect(new URL(fork.url).hostname).toBe('127.0.0.1')
    expect(await fork.client.getChainId()).toBe(chainIds.localFork)
    expect(await fork.client.getBlockNumber()).toBe(70089821n)
  } catch (error) {
    if (!(error instanceof ForkUnavailable)) throw error
    console.warn(`not run in sandbox: ${error.message}`)
    context.skip('not run in sandbox')
  } finally { await fork?.close() }
}, 150000)
