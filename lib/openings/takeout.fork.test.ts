// Rehearsal on a local copy of Base Sepolia: someone pairs into the live opening, it opens, they claim their
// market shares, then take half and then the rest out with the same arguments the opening page sends.
// Nothing is sent to Base Sepolia itself.
import { it, expect } from 'vitest'
import { createWalletClient, encodeAbiParameters, erc20Abi, http, keccak256, maxUint256, parseAbi, toHex, type Address, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { startFork, ForkUnavailable } from '@/lib/agentic/demo/runtime'
import { rpcClient } from '@/lib/agentic/ops/state'
import { MARKET_ENGINE_ABI } from '@/lib/web3/artifacts/marketEngine'
import { OPENING_ABI } from './read'
import { takeOutArgs, takeOutQuote, takeOutShares } from './takeout'

const OPENING = '0xF5d7d5bcECD6C0372921466523a91E9A120f444E' as const
const PHASES = ['created', 'committed', 'pairing', 'opened', 'missed']
// Anvil's first development key, funded only on the local fork.
const backer = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80')

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)('a backer pairs, claims, and takes half then all of their shares out', async (test) => {
  const upstream = process.env.BASE_SEPOLIA_RPC_URL!
  let block: number
  try { block = Number(await rpcClient(upstream).getBlockNumber()) } catch (e) { console.warn(`not run: fork RPC unavailable: ${e}`); test.skip(); return }
  let fork: Awaited<ReturnType<typeof startFork>>
  try { fork = await startFork(upstream, block) } catch (e) { if (e instanceof ForkUnavailable) { console.warn(e.message); test.skip(); return } throw e }
  try {
    const pub = fork.client as unknown as PublicClient
    const rpc = (method: string, params: unknown[] = []) => pub.request({ method: method as never, params: params as never })
    const chain = { id: 31337, name: 'fork', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [fork.url] } } } as const
    const wallet = createWalletClient({ account: backer, chain, transport: http(fork.url) })
    const read = <T>(address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) =>
      pub.readContract({ address, abi: abi as never, functionName: functionName as never, args: args as never }) as Promise<T>
    const send = async (address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) => {
      const hash = await wallet.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, chain })
      expect((await pub.waitForTransactionReceipt({ hash })).status).toBe('success')
    }

    const [quote, token, engine, closesAt] = await Promise.all([read<Address>(OPENING, OPENING_ABI, 'quote'), read<Address>(OPENING, OPENING_ABI, 'token'),
      read<Address>(OPENING, OPENING_ABI, 'engine'), read<bigint>(OPENING, OPENING_ABI, 'closesAt')])

    // Give the backer 25 test USDC on the fork by writing its balance slot (found by probing, never assumed).
    const amount = 25_000_000n
    let funded = false
    for (let slot = 0n; slot < 20n && !funded; slot++) {
      const key = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [backer.address, slot]))
      await rpc('anvil_setStorageAt', [quote, key, toHex(amount, { size: 32 })])
      funded = (await read<bigint>(quote, erc20Abi, 'balanceOf', [backer.address])) === amount
      if (!funded) await rpc('anvil_setStorageAt', [quote, key, toHex(0n, { size: 32 })])
    }
    expect(funded).toBe(true)

    await send(quote, erc20Abi, 'approve', [OPENING, maxUint256])
    await send(OPENING, OPENING_ABI, 'pair', [amount])
    await rpc('evm_setNextBlockTimestamp', [Number(closesAt) + 60]); await rpc('evm_mine')
    await send(OPENING, OPENING_ABI, 'close')
    expect(PHASES[await read<number>(OPENING, parseAbi(['function phase() view returns (uint8)']), 'phase')]).toBe('opened')
    await send(OPENING, OPENING_ABI, 'claim')
    const held = await read<bigint>(engine, erc20Abi, 'balanceOf', [backer.address])
    expect(held).toBeGreaterThan(0n)

    // Half, then the rest: preview by simulation, then send with the page's 1% minimums.
    for (const fraction of [0.5, 1] as const) {
      const before = await read<bigint>(engine, erc20Abi, 'balanceOf', [backer.address])
      const shares = takeOutShares(before, fraction)
      const { result } = await pub.simulateContract({ account: backer.address, address: engine, abi: MARKET_ENGINE_ABI, functionName: 'withdraw', args: [shares, backer.address, 0n, 0n] })
      const q = takeOutQuote(shares, result as readonly [bigint, bigint, bigint], quote, token)
      expect(q.usdc + q.token).toBeGreaterThan(0n)
      const [usdc0, tok0] = await Promise.all([read<bigint>(quote, erc20Abi, 'balanceOf', [backer.address]), read<bigint>(token, erc20Abi, 'balanceOf', [backer.address])])
      await send(engine, MARKET_ENGINE_ABI, 'withdraw', takeOutArgs(q, backer.address, quote, token))
      const [usdc1, tok1, after] = await Promise.all([read<bigint>(quote, erc20Abi, 'balanceOf', [backer.address]), read<bigint>(token, erc20Abi, 'balanceOf', [backer.address]),
        read<bigint>(engine, erc20Abi, 'balanceOf', [backer.address])])
      expect(usdc1 - usdc0).toBe(q.usdc)
      expect(tok1 - tok0).toBe(q.token)
      expect(after).toBe(before - shares)
    }
    expect(await read<bigint>(engine, erc20Abi, 'balanceOf', [backer.address])).toBe(0n)
  } finally { await fork.close() }
}, 180_000)
