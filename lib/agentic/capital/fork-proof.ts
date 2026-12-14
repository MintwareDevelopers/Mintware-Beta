import { expect } from 'vitest'
import { encodeFunctionData, erc20Abi, type Address, type Hex, type PublicClient } from 'viem'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'
import { assertLocalForkRpc } from '../chains'
import type { Entry } from '../supervisor/registry'
import { readEngine } from './read'
import { capitalFacts } from './facts'
import type { Position, Snapshot } from './types'

/** Called by the real T15.3 lifecycle test on the anvil it just started.
 * No additional public admission or simulated model state. */
export function capitalForkProof(client: PublicClient, url: string, entry: Entry, wallet: Address) {
  if (client.transport.url !== assertLocalForkRpc(url)) throw Error('local_fork_client_required')
  const request = (method: string, params: unknown[]) =>
    client.request({ method: method as never, params: params as never })
  const stages: { stage: string; snapshot: Snapshot; facts: ReturnType<typeof capitalFacts> }[] = []
  async function capture(stage: string) {
    expect(await client.getChainId()).toBe(31337)
    expect(String(await client.request({ method: 'web3_clientVersion' })).toLowerCase()).toContain(
      'anvil',
    )
    const head = await client.getBlock()
    const position = await readEngine(entry, wallet, client, head, { fork: url, inbox: [] })
    const snapshot: Snapshot = {
      label: 'Testnet only',
      wallet,
      blocks: {
        [entry.chainId]: {
          number: String(head.number),
          hash: head.hash!,
          timestamp: Number(head.timestamp),
        },
      },
      positions: [position],
      unavailable: [],
      excluded: [],
    }
    stages.push({ stage, snapshot, facts: capitalFacts(snapshot) })
    return position
  }
  async function settle(position: Position) {
    expect(await client.getChainId()).toBe(31337)
    expect(String(await client.request({ method: 'web3_clientVersion' })).toLowerCase()).toContain(
      'anvil',
    )
    expect(position.exit.status).toBe('simulated')
    // Revert local settlement so the original ops proof can continue unchanged.
    const checkpoint = await request('evm_snapshot', [])
    const balance = (token: string) =>
      client.readContract({
        address: token as Address,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [wallet],
      })
    const before = await Promise.all(position.exit.amounts.map((a) => balance(a.token)))
    await request('anvil_impersonateAccount', [wallet])
    try {
      const hash = (await request('eth_sendTransaction', [
        {
          from: wallet,
          to: entry.address,
          data: encodeFunctionData({
            abi: MARKET_ENGINE_ABI,
            functionName: 'withdraw',
            args: [BigInt(position.shares), wallet, 0n, 0n],
          }),
          gas: '0x1c9c380',
        },
      ])) as Hex
      expect((await client.waitForTransactionReceipt({ hash })).status).toBe('success')
      const after = await Promise.all(position.exit.amounts.map((a) => balance(a.token)))
      after.forEach((amount, i) =>
        expect(String(amount - before[i])).toBe(position.exit.amounts[i].amount),
      )
      const remaining = await client.readContract({
        address: entry.address as Address,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [wallet],
      })
      expect(String(BigInt(position.shares) - remaining)).toBe(position.exit.burned)
      return { hash, exactAmountsAndBurnedSharesMatch: true }
    } finally {
      await request('anvil_stopImpersonatingAccount', [wallet])
      await request('evm_revert', [checkpoint])
    }
  }
  return { capture, settle, stages }
}
