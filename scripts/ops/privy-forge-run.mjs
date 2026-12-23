#!/usr/bin/env node
// Reusable testnet-only Forge simulation -> Privy signing runner. Import from an install command.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createPublicClient, decodeFunctionData, http, isAddress, keccak256, parseAbi, parseEventLogs, recoverTransactionAddress, zeroAddress } from 'viem'
import { rehearsalRpc, validateCreateReceipt, validateSteps } from './lib/privy-forge-steps.mjs'

export const ROOT = fileURLToPath(new URL('../../', import.meta.url))
export const MODULE_HASH = '0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1'
export const json = (v) => JSON.stringify(v, (_, x) => typeof x === 'bigint' ? x.toString() : x, 2)
const fundingAbi = parseAbi([
  'function mint(address to, uint256 amount)',
  'function balanceOf(address) view returns (uint256)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
])
const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

export function checkPreRunFunding(funding) {
  if (funding.some(f => !f.createdByPlan && f.shortfallRaw > 0n && !f.openFaucetInScript)) {
    throw Error('token shortfall: fund the seat by the exact additional raw amounts printed above; nothing sent')
  }
}

/** Resolve created tokens from simulation identities; require a real CREATE and covering mint calldata. */
export function checkPlanFunding(plan, funding, owner) {
  return funding.filter(f => f.createdByPlan).map(f => {
    const token = plan.said[f.createdByPlan]
    const created = plan.steps.findIndex(s => !s.to && sameAddress(s.predicted, token))
    const mintStep = plan.steps.findIndex((s, i) => {
      if (i <= created || !sameAddress(s.to, token)) return false
      try {
        const { functionName, args } = decodeFunctionData({ abi: fundingAbi, data: s.input ?? s.data })
        return functionName === 'mint' && sameAddress(args[0], owner) && args[1] >= f.requiredRaw
      } catch { return false }
    })
    if (created < 0 || mintStep < 0) throw Error(`plan-created token ${f.label}: missing CREATE or covering mint to seat`)
    return { ...f, token, mintStep }
  })
}

export function seatAddress(prefix) {
  const address = process.env[`${prefix}_PRIVY_ADDRESS`]?.trim()
  if (!isAddress(address ?? '') || /^0x0{40}$/i.test(address)) throw Error(`${prefix}_PRIVY_ADDRESS is required (nonzero address)`)
  return address
}
function privyConfig(prefix) {
  const address = seatAddress(prefix)
  const walletId = process.env[`${prefix}_PRIVY_WALLET_ID`]?.trim()
  const { PRIVY_APP_ID: appId, PRIVY_APP_SECRET: appSecret } = process.env
  if (!walletId || !appId || !appSecret) throw Error(`Privy credentials missing for ${prefix}`)
  return { address, walletId, appId, appSecret }
}
export async function privyAccount(prefix) {
  const { address, walletId, appId, appSecret } = privyConfig(prefix)
  const { PrivyClient } = await import('@privy-io/server-auth')
  const { createViemAccount } = await import('@privy-io/server-auth/viem')
  const auth = process.env[`${prefix}_PRIVY_AUTH_KEY`]
  const privy = auth ? new PrivyClient(appId, appSecret, { walletApi: { authorizationPrivateKey: auth } }) : new PrivyClient(appId, appSecret)
  return createViemAccount({ walletId, address, privy })
}

export async function createForgeRun({ chainId = Number(process.env.CHAIN), prefix, label, broadcast = false, additionalPrefixes = [], allowMainnetReadOnly = false }) {
  const rpc = rehearsalRpc(chainId, process.env.LAUNCH_REHEARSAL_RPC, { allowMainnetReadOnly })
  const owner = seatAddress(prefix)
  const seats = [prefix, ...additionalPrefixes].map(p => ({ prefix: p, owner: seatAddress(p) }))
  if (new Set(seats.map(s => s.owner.toLowerCase())).size !== seats.length) throw Error('duplicate signing seat')
  const pub = createPublicClient({ transport: http(rpc) })
  mkdirSync(resolve(ROOT, 'tmp'), { recursive: true })
  const log = resolve(ROOT, 'tmp', `privy-forge-${label.replace(/[^a-z0-9-]/gi, '-')}-${Date.now()}-${process.pid}-${randomUUID()}.json`)
  const locks = seats.map(s => resolve(ROOT, 'tmp', `privy-forge-${chainId}-${s.owner.toLowerCase()}.lock`))
  const held = []
  const release = () => { for (const lock of held.splice(0)) unlinkSync(lock) }
  const state = { chainId, owner, prefix, rpc, broadcast, steps: [], simulations: [] }
  const save = (extra = {}) => {
    Object.assign(state, extra)
    writeFileSync(`${log}.new`, json(state) + '\n')
    renameSync(`${log}.new`, log)
  }
  save()
  const stop = (e) => {
    save({ error: e.shortMessage ?? e.message, stopped: true })
    return Error(`${e.shortMessage ?? e.message}\nDon't run it again. Inspect and reconcile the step log: ${log}`)
  }
  try {
    for (const lock of locks) {
      try { closeSync(openSync(lock, 'wx')); held.push(lock); writeFileSync(lock, log + '\n') }
      catch { throw Error(`seat has a runner lock: ${lock}; reconcile the log named there before removing it`) }
    }
    for (const seat of seats) privyConfig(seat.prefix) // Preserve the original launchers' setup check even for a dry run.
    if (await pub.getChainId() !== chainId) throw Error(`RPC chain differs from expected ${chainId}`)
    for (const seat of seats) await idle(undefined, seat.owner)
  } catch (e) { release(); throw stop(e) }

  async function idle(expected, address = owner) {
    const latest = await pub.getTransactionCount({ address, blockTag: 'latest' })
    const pending = await pub.getTransactionCount({ address, blockTag: 'pending' })
    if (latest !== pending) throw Error(`seat has transactions in flight: latest ${latest}, pending ${pending}`)
    if (expected !== undefined && latest !== expected) throw Error(`seat nonce changed: expected ${expected}, got ${latest}`)
    return latest
  }
  async function simulate(script, env, marker = 'LAUNCH_OK') {
    if (Object.keys(env).some(k => /PRIVATE_KEY|AUTH_KEY|SECRET|PRIVY|FOUNDRY|RPC_URL/.test(k))) throw Error('secret or runtime override in Forge environment')
    const nonces = Object.fromEntries(await Promise.all(seats.map(async s => [s.owner.toLowerCase(), await idle(undefined, s.owner)])))
    const nonce = nonces[owner.toLowerCase()]
    const output = `${log}.simulation-${state.simulations.length}.txt`
    // Arguments are passed as argv, never interpolated into shell code. No wallet credentials reach Forge.
    const sim = spawnSync('bash', ['-c', 'export PATH="$HOME/.foundry/bin:$PATH"; output="$1"; shift; forge "$@" > "$output" 2>&1', 'privy-forge', output,
      'script', script, '--rpc-url', rpc, '--sender', owner], {
      cwd: ROOT, env: { HOME: process.env.HOME, PATH: process.env.PATH, ...env }, encoding: 'utf8',
    })
    state.simulations.push({ script, output, nonce }); save()
    const out = readFileSync(output, 'utf8')
    if (sim.error || sim.status !== 0 || !out.includes(marker)) throw Error(`Forge simulation failed; no steps from this plan sent. See ${output}\n${out.split('\n').slice(-20).join('\n')}`)
    const said = Object.fromEntries([...out.matchAll(/^\s{2}([a-z_0-9]+) (\S+)\s*$/gm)].map(m => [m[1], m[2]]))
    const run = out.match(/Transactions saved to:\s*([^\r\n]+dry-run[^\r\n]*\.json)/i)?.[1]?.trim()
    if (!run) throw Error(`Forge did not write a dry-run transaction file; see ${output}`)
    const steps = JSON.parse(readFileSync(resolve(ROOT, run), 'utf8')).transactions.map(t => ({
      ...t.transaction,
      name: `${t.contractName ?? 'contract'}.${t.function ?? t.transactionType}`,
      predicted: t.transactionType === 'CREATE' ? t.contractAddress : null,
    }))
    validatePlan(steps, nonces)
    for (const seat of seats) await idle(nonces[seat.owner.toLowerCase()], seat.owner)
    const fees = await pub.estimateFeesPerGas()
    const gasFunding = []
    for (const seat of seats) {
      const cost = steps.filter(s => sameAddress(s.from, seat.owner)).reduce((n, s) => n + BigInt(s.gas) * 13n / 10n, 0n) * fees.maxFeePerGas
      const balance = await pub.getBalance({ address: seat.owner })
      gasFunding.push({ ...seat, estimatedFeeWei: cost, balanceWei: balance, shortfallWei: cost > balance ? cost - balance : 0n })
    }
    save({ plan: { script, said, steps, nonce, nonces, gasFunding } })
    for (const row of gasFunding) console.log(`Gas funding: ${json(row)}`)
    console.log(`${steps.length} simulated steps; log ${log}`)
    if (gasFunding.some(f => f.shortfallWei > 0n)) throw Error('test gas shortfall: fund each seat by the additional wei printed above')
    return { steps, said, nonce, nonces }
  }
  function validatePlan(steps, nonces) {
    if (!steps.length) throw Error('simulation produced no steps')
    if (steps.some(s => !seats.some(seat => sameAddress(seat.owner, s.from)))) throw Error('sender differs from Privy seats')
    for (const seat of seats) {
      const own = steps.filter(s => sameAddress(s.from, seat.owner))
      if (own.length) validateSteps(own, { owner: seat.owner, chainId, nonce: nonces[seat.owner.toLowerCase()], allowMainnetReadOnly })
    }
  }

  async function execute(plan, verify, funding = []) {
    checkPreRunFunding(funding)
    const createdFunding = checkPlanFunding(plan, funding, owner)
    save({ createdFunding })
    if (!broadcast) { save({ dryRun: true }); return }
    const nonces = plan.nonces ?? { [owner.toLowerCase()]: plan.nonce }
    validatePlan(plan.steps, nonces)
    for (const seat of seats) await idle(nonces[seat.owner.toLowerCase()], seat.owner)
    const currentFees = await pub.estimateFeesPerGas()
    for (const seat of seats) {
      const required = plan.steps.filter(s => sameAddress(s.from, seat.owner))
        .reduce((n, s) => n + BigInt(s.gas) * 13n / 10n, 0n) * currentFees.maxFeePerGas
      if (await pub.getBalance({ address: seat.owner }) < required) throw Error(`test gas shortfall before first send for ${seat.prefix}`)
    }
    const accounts = new Map()
    for (const [i, s] of plan.steps.entries()) {
      const seat = seats.find(seat => sameAddress(seat.owner, s.from))
      const sender = seat.owner
      const nonce = Number(BigInt(s.nonce))
      await idle(nonce, sender)
      if (await pub.getChainId() !== chainId) throw Error('RPC chain changed before send')
      const tx = { to: s.to ?? undefined, data: s.input ?? s.data, value: BigInt(s.value ?? 0), nonce }
      let est
      for (let attempt = 1; est === undefined; attempt++) {
        try { est = await pub.estimateGas({ account: sender, ...tx }) }
        catch (e) { if (attempt === 6) throw e; await new Promise(r => setTimeout(r, 3000)) }
      }
      const fees = await pub.estimateFeesPerGas()
      const gas = est * 13n / 10n
      const remainingGas = plan.steps.slice(i + 1).filter(step => sameAddress(step.from, sender)).reduce((n, step) => n + BigInt(step.gas) * 13n / 10n, gas)
      if (await pub.getBalance({ address: sender }) < remainingGas * fees.maxFeePerGas + tx.value) throw Error(`insufficient remaining gas balance before step ${i + 1}`)
      await idle(tx.nonce, sender)
      const row = { name: s.name, seat: seat.prefix, from: sender, nonce: tx.nonce, predicted: s.predicted, status: 'signing' }
      state.steps.push(row); save()
      if (!accounts.has(seat.prefix)) accounts.set(seat.prefix, await privyAccount(seat.prefix))
      const account = accounts.get(seat.prefix)
      const raw = await account.signTransaction({ ...tx, chainId, type: 'eip1559', gas, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas })
      const hash = keccak256(raw)
      Object.assign(row, { hash, status: 'signed' }); save()
      if ((await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase() !== sender.toLowerCase()) throw Error('Privy wallet ID signed as a different address; transaction was not sent')
      await idle(tx.nonce, sender)
      await pub.sendRawTransaction({ serializedTransaction: raw })
      row.status = 'sent'; save()
      const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000, confirmations: 2 })
      Object.assign(row, { status: rc.status, block: rc.blockNumber, contractAddress: rc.contractAddress }); save()
      if (rc.status !== 'success') throw Error(`step ${i + 1} reverted: ${hash}`)
      validateCreateReceipt(s, rc)
      if (s.predicted && (await pub.getCode({ address: s.predicted }) ?? '0x').length <= 2) throw Error(`CREATE has no code: ${s.predicted}`)
      for (const f of createdFunding.filter(f => f.mintStep === i)) {
        const minted = parseEventLogs({ abi: fundingAbi, eventName: 'Transfer', logs: rc.logs ?? [] })
          .filter(l => sameAddress(l.address, f.token) && sameAddress(l.args.from, zeroAddress) && sameAddress(l.args.to, owner))
          .reduce((total, l) => total + l.args.value, 0n)
        const balance = await pub.readContract({ address: f.token, abi: fundingAbi, functionName: 'balanceOf', args: [owner], blockNumber: rc.blockNumber })
        if (minted < f.requiredRaw || balance < f.requiredRaw) throw Error(`plan-created token ${f.label}: confirmed mint or seat balance does not cover seed`)
        row.funding = { token: f.token, requiredRaw: f.requiredRaw, mintedRaw: minted, balanceRaw: balance }; save()
      }
      console.log(`Confirmed ${i + 1}/${plan.steps.length}: ${s.name}`)
    }
    if (verify) save({ verified: await verify(plan.said) })
  }
  // One encompassing guard also handles post-send verification failures. Failed broadcast runs retain the lock.
  async function guard(work) {
    try { const result = await work(); save({ complete: true }); release(); return result }
    catch (e) { if (!broadcast || state.steps.length === 0) release(); throw stop(e) }
  }
  return { pub, owner, rpc, log, save, simulate, execute, guard }
}
