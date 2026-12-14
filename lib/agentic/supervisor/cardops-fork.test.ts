import { randomUUID } from 'node:crypto'
import { weeklyMeasures, weeklyMarkdown, isoWeek } from './weekly'
import { writeEvidence } from '../evidence'
// T20 reuses the T15/T18 local fork setup verbatim; cycles below run through the supervisor.
import { runOnce } from './run'
import { registry } from './registry'
import { normalize } from './adapters'
import { project } from './inbox'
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
import { relayer, member, execute } from '../cardops/execute'
import { readSnapshot, abi, type Context } from '../cardops/state'
import { cycle } from '../cardops/cycle'
import { policy } from '../cardops/policy'
import { fixtureContext } from '@/evals/agentic/cardops/fixtures'

it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)(
  'local Base Sepolia: deploy, deposit, timelock, spend/refill, replay, refund/sweep, cap, pause',
  async (test) => {
    const buildRoot = `tmp/agentic-forge-supervisor-cardops-${randomUUID()}`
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
        { timeout: 180000, maxBuffer: 8 * 1024 * 1024 }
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
          await readFile(`${buildRoot}/out/${name}.sol/${name}.json`, 'utf8')
        )
        const r = await receipt(
          await admin.deployContract({
            chain: null,
            abi: artifact.abi,
            bytecode: artifact.bytecode.object,
            args,
            gas: 12000000n,
          })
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
          encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [member.address, slot])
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
        'function unpause()',
      ])
      const setup = async (at: Address, name: string, args: unknown[] = [], asMember = false) =>
        receipt(
          await (asMember ? user : admin).writeContract({
            chain: null,
            address: at,
            abi: setupAbi,
            functionName: name as never,
            args: args as never,
          })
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
        })
      )
      await receipt(
        await user.writeContract({
          chain: null,
          address: vault,
          abi,
          functionName: 'deposit',
          args: [2000000000n, member.address],
        })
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
          })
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
        })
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
      const supervisor = new OpsStore(`${store.root}/supervisor`)
      let supervisorTime = Date.now()
      const supervised = async () => {
        let output: Awaited<ReturnType<typeof cycle>> | undefined
        await runOnce(
          [{ ...registry[3], skills: [{ name: 'cardops', cadenceSecs: 1 }] }],
          { fork: url, executeLocal: true },
          {
            store: supervisor,
            now: () => (supervisorTime += 1000),
            runner: async (e, k) => {
              output = await cycle(options)
              return normalize(e, k, output)
            },
          }
        )
        expect(output).toBeDefined()
        await writeEvidence(
          'evals/agentic/supervisor/cardops-supervisor-fork.json',
          JSON.stringify(await supervisor.entries(), null, 2)
        )
        return output!
      }
      const refill = await supervised()
      expect(refill.decisions[0].action).toBe('refill')
      expect(refill.outcomes[0].status, JSON.stringify(refill)).toBe('sent')
      expect((await snapshot()).balance).toBe('100000000')
      await supervised()
      expect(project(await supervisor.entries()).filter((i) => i.blocking)).toHaveLength(0)
      expect(
        (await execute(s, policy, refill.decisions[0], { rpc: url, executeLocal: true, store }))
          .status
      ).toBe('duplicate')
      // Merchant refund pushes buffer to $150; member signs exact approval and ERC4626 deposit.
      await receipt(
        await admin.writeContract({
          chain: null,
          address: asset,
          abi: erc20Abi,
          functionName: 'transfer',
          args: [member.address, 50000000n],
        })
      )
      await log('refund')
      await snapshot()
      const sweep = await supervised()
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
        })
      )
      await log('cap_exhausted')
      await snapshot()
      const capped = await supervised()
      expect(capped.decisions[0].reason).toBe('cap_exhausted')
      expect(capped.decisions[0].resetAt).toBeGreaterThan(s.timestamp)
      await setup(gateway, 'pause')
      await log('paused')
      const paused = await supervised()
      expect(paused.decisions[0].reason).toBe('paused')
      expect(paused.outcomes[0].hashes).toHaveLength(0)
      expect(
        project(await supervisor.entries()).some((i) => i.key === 'paused' && i.blocking)
      ).toBe(true)
      await setup(gateway, 'unpause')
      await req('evm_setNextBlockTimestamp', [s.resetAt + 1])
      await req('evm_mine', [])
      const refreshed = Number((await client.getBlock()).timestamp)
      context.tunedThrough = refreshed
      context.settled = context.settled.map((x, i) => ({ ...x, at: refreshed - 86400 - i * 3600 }))
      await snapshot()
      const recovered = await supervised()
      expect(recovered.outcomes[0].status).toBe('sent')
      await snapshot()
      await supervised()
      expect(project(await supervisor.entries()).filter((i) => i.blocking)).toHaveLength(0)
      expect(
        project(await supervisor.entries()).some((i) => i.key === 'paused' && i.state === 'cleared')
      ).toBe(true)
      // Exercise the actual CLI with a reviewed local binding after another refund.
      await receipt(
        await admin.writeContract({
          chain: null,
          address: asset,
          abi: erc20Abi,
          functionName: 'transfer',
          args: [member.address, 50000000n],
        })
      )
      await snapshot()
      const localCardFile = `${store.root}/local-card.json`
      const { writeFile } = await import('node:fs/promises')
      await writeFile(localCardFile, JSON.stringify({ gateway, vault, context }))
      const cliStore = new OpsStore(`${store.root}/cli`)
      const cli = await promisify(execFile)(
        process.execPath,
        [
          'node_modules/tsx/dist/cli.mjs',
          'scripts/agentic-supervisor.ts',
          '--once',
          '--fork',
          url,
          '--execute-local',
          '--local-card',
          localCardFile,
          '--state-dir',
          cliStore.root,
        ],
        {
          timeout: 90000,
          maxBuffer: 4 * 1024 * 1024,
          env: {
            ...process.env,
            AGENTIC_MONITOR_TENANT_ID: '',
            MARKET_ENGINE_QUOTE_ASSET_84532: asset,
            MARKET_ENGINE_OWNER_84532: '0x9c646C48a302f4725450669f1218d3FDb3e933AD',
            MARKET_OWNED_ENGINE_CODEHASHES_84532:
              '0x91180765cf267a529f4027840f73239683b8767d1191fd488fb507847079f86b',
          },
        }
      )
      expect(
        JSON.parse(cli.stdout).runs.find((r: { entry: string }) => r.entry === 'card-fixture')
          .status
      ).toBe('ok')
      const cliEvents = await cliStore.entries()
      const skillRecords = cliEvents.filter(e => e.kind === 'supervisor_skill')
      expect(skillRecords.length).toBeGreaterThan(0)
      for (const record of skillRecords) expect(record.modelUsage).toEqual({calls: 0, costUsd: 0})
      const report = weeklyMeasures(cliEvents, isoWeek(Number(skillRecords[0].finishedAt)))
      expect(weeklyMarkdown(report)).toContain('- Model cost: $0.00 / 0 calls')
      expect(
        cliEvents.find((r) => r.kind === 'supervisor_skill' && r.skill === 'cardops')?.actionsTaken
      ).toBe(1)
      expect((await snapshot()).balance).toBe('100000000')
      await writeEvidence(
        'evals/agentic/supervisor/cli-fork.json',
        JSON.stringify(cliEvents, null, 2)
      )
      console.log(`Cardops fork evidence: ${store.root}`)
    } finally {
      await fork?.close(); await rm(buildRoot, { recursive: true, force: true })
    }
  },
  240000
)
