import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, rm } from 'node:fs/promises'
import {
  createWalletClient,
  erc20Abi,
  parseAbi,
  zeroAddress,
  toHex,
  keccak256,
  encodeAbiParameters,
  type Address,
  type Hex,
} from 'viem'
import { startFork, ForkUnavailable } from '../demo/runtime'
import { rpcClient } from '../ops/state'
import { OpsStore } from '../ops/store'
import { relayer, member, execute } from './execute'
import { readSnapshot, abi, type Context } from './state'
import { cycle } from './cycle'
import { policy } from './policy'
import { fixtureContext } from '@/evals/agentic/cardops/fixtures'

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'local Base Sepolia: deploy, deposit, timelock, spend/refill, replay, refund/sweep, cap, pause',
  async (test) => {
    const buildRoot = `tmp/agentic-forge-cardops-${randomUUID()}`
    let fork: Awaited<ReturnType<typeof startFork>> | undefined
    const upstream = 'https://base-sepolia-rpc.publicnode.com'
    try {
      let block: number
      try {
        block = Number(await rpcClient(upstream).getBlockNumber())
      } catch (e) {
        console.warn(`not run in sandbox: fork RPC unavailable: ${e}`)
        test.skip('not run in sandbox')
        return
      }
      try {
        fork = await startFork(upstream, block)
      } catch (e) {
        if (e instanceof ForkUnavailable) {
          console.warn(`not run in sandbox: ${e.message}`)
          test.skip('not run in sandbox')
          return
        }
        throw e
      }
      const { client, transport, url } = fork
      expect(new URL(url).hostname).toBe('127.0.0.1')
      expect(await client.getChainId()).toBe(31337)
      expect(String(await client.request({ method: 'web3_clientVersion' }))).toMatch(/anvil/i)
      await promisify(execFile)(
        'bash',
        [
          '-c',
          `~/.foundry/bin/forge build --out ${buildRoot}/out --cache-path ${buildRoot}/cache --offline contracts-v4/src/payments/MintwareYieldVault.sol contracts-v4/src/payments/MintwarePaymentGateway.sol contracts-v4/src/vaults/MintwareIdleYieldAdapter.sol`,
        ],
        { timeout: 180000, maxBuffer: 8 * 1024 * 1024 },
      )
      const store = new OpsStore(`tmp/agentic-cardops-fork-${Date.now()}`)
      const req = (method: string, params: unknown[]) =>
        client.request({ method: method as never, params: params as never })
      for (const a of [relayer, member])
        await req('anvil_setBalance', [a.address, toHex(10n ** 20n)])
      const admin = createWalletClient({ account: relayer, transport })
      const user = createWalletClient({ account: member, transport })
      const receipt = async (hash: Hex) => {
        const r = await client.waitForTransactionReceipt({ hash })
        expect(r.status).toBe('success')
        return r
      }
      const deploy = async (name: string, args: unknown[]) => {
        const artifact = JSON.parse(
          await readFile(`${buildRoot}/out/${name}.sol/${name}.json`, 'utf8'),
        )
        const r = await receipt(
          await admin.deployContract({
            chain: null,
            abi: artifact.abi,
            bytecode: artifact.bytecode.object,
            args,
            gas: 12000000n,
          }),
        )
        expect(r.contractAddress).toBeTruthy()
        return r.contractAddress!
      }
      const asset = '0x036CbD53842c5426634e7929541eC2318f3dCF7e' as Address
      // Fund test USDC on the LOCAL fork only; discover the proxy balance mapping without
      // depending on a funded whale or mint authority. Restore every unsuccessful probe.
      let funded = false
      for (let slot = 0n; slot < 30n; slot++) {
        const key = keccak256(
          encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [member.address, slot]),
        )
        const old = await client.getStorageAt({ address: asset, slot: key })
        await req('anvil_setStorageAt', [asset, key, toHex(3000000000n, { size: 32 })])
        if (
          (await client.readContract({
            address: asset,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [member.address],
          })) === 3000000000n
        ) {
          funded = true
          break
        }
        await req('anvil_setStorageAt', [asset, key, old ?? toHex(0n, { size: 32 })])
      }
      expect(funded, 'USDC balance mapping found').toBe(true)
      const adapter = await deploy('MintwareIdleYieldAdapter', [
        asset,
        zeroAddress,
        relayer.address,
        10000000000n,
      ])
      const vault = await deploy('MintwareYieldVault', [asset, adapter, relayer.address])
      const gateway = await deploy('MintwarePaymentGateway', [vault, relayer.address])
      const setupAbi = parseAbi([
        'function setVault(address)',
        'function setGateway(address)',
        'function proposeBuffer(address)',
        'function acceptBuffer()',
        'function setUserCap(address,uint256)',
        'function setGlobalCap(uint256)',
        'function pause()',
      ])
      const setup = async (at: Address, name: string, args: unknown[] = [], asMember = false) =>
        receipt(
          await (asMember ? user : admin).writeContract({
            chain: null,
            address: at,
            abi: setupAbi,
            functionName: name as never,
            args: args as never,
          }),
        )
      await setup(adapter, 'setVault', [vault])
      await setup(vault, 'setGateway', [gateway])
      await receipt(
        await user.writeContract({
          chain: null,
          address: asset,
          abi: erc20Abi,
          functionName: 'approve',
          args: [vault, 2000000000n],
        }),
      )
      await receipt(
        await user.writeContract({
          chain: null,
          address: vault,
          abi,
          functionName: 'deposit',
          args: [2000000000n, member.address],
        }),
      )
      await setup(gateway, 'proposeBuffer', [member.address], true)
      const eta = await client.readContract({
        address: gateway,
        abi,
        functionName: 'bufferEta',
        args: [member.address],
      })
      await req('evm_setNextBlockTimestamp', [Number(eta)])
      await req('evm_mine', [])
      await setup(gateway, 'acceptBuffer', [], true)
      await setup(gateway, 'setUserCap', [member.address, 1000000000n])
      await setup(gateway, 'setGlobalCap', [1000000000n])
      const context: Context = structuredClone(fixtureContext)
      const now = Number((await client.getBlock()).timestamp)
      context.tunedThrough = now
      context.settled = context.settled.map((x, i) => ({ ...x, at: now - 86400 - i * 3600 }))
      const snapshot = async () => {
        context.dbBalance = String(
          await client.readContract({
            address: asset,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [member.address],
          }),
        )
        return readSnapshot(84532, gateway, vault, context, url)
      }
      const log = async (step: string) => {
        const s = await snapshot()
        await store.append({ kind: 'fork_step', step, snapshot: s })
        return s
      }
      await log('deployed_and_deposited')
      // Spend leaves $20; remaining USDC is held by the disposable test merchant/admin.
      await receipt(
        await user.writeContract({
          chain: null,
          address: asset,
          abi: erc20Abi,
          functionName: 'transfer',
          args: [relayer.address, 980000000n],
        }),
      )
      let s = await log('card_spend')
      const options = {
        chainId: 84532,
        gateway,
        vault,
        context,
        fork: url,
        executeLocal: true,
        store,
      }
      const refill = await cycle(options)
      expect(refill.decisions[0].action).toBe('refill')
      expect(refill.outcomes[0].status, JSON.stringify(refill)).toBe('sent')
      expect((await snapshot()).balance).toBe('100000000')
      expect(
        (await execute(s, policy, refill.decisions[0], { rpc: url, executeLocal: true, store }))
          .status,
      ).toBe('duplicate')
      // Merchant refund pushes buffer to $150; member signs exact approval and ERC4626 deposit.
      await receipt(
        await admin.writeContract({
          chain: null,
          address: asset,
          abi: erc20Abi,
          functionName: 'transfer',
          args: [member.address, 50000000n],
        }),
      )
      await log('refund')
      await snapshot()
      const sweep = await cycle(options)
      expect(sweep.decisions[0].action).toBe('sweep')
      expect(sweep.outcomes[0].status, JSON.stringify(sweep)).toBe('sent')
      expect((await snapshot()).balance).toBe('100000000')
      s = await snapshot()
      const convertAbi = parseAbi(['function convertToShares(uint256) view returns (uint256)'])
      const shares = await client.readContract({
        address: vault,
        abi: convertAbi,
        functionName: 'convertToShares',
        args: [BigInt(s.userRemaining)],
      })
      await receipt(
        await admin.writeContract({
          chain: null,
          address: gateway,
          abi,
          functionName: 'refill',
          args: [keccak256(toHex('fixture-cap-exhaustion')), member.address, shares],
        }),
      )
      await log('cap_exhausted')
      await snapshot()
      const capped = await cycle(options)
      expect(capped.decisions[0].reason).toBe('cap_exhausted')
      expect(capped.decisions[0].resetAt).toBeGreaterThan(s.timestamp)
      await setup(gateway, 'pause')
      await log('paused')
      const paused = await cycle(options)
      expect(paused.decisions[0].reason).toBe('paused')
      expect(paused.outcomes[0].hashes).toHaveLength(0)
      console.log(`Cardops fork evidence: ${store.root}`)
    } finally {
      await fork?.close(); await rm(buildRoot, { recursive: true, force: true })
    }
  },
  240000,
)
