#!/usr/bin/env node
// Installs the example market opening on Base Sepolia, signed by a Privy server wallet. No private key is typed,
// read or stored: Privy signs each step inside its own service.
//
//   node --env-file=<Privy env file> scripts/ops/launch-market-opening.mjs              check only, sends nothing
//   node --env-file=<Privy env file> scripts/ops/launch-market-opening.mjs --broadcast  install it on the TEST network
//
// Needs PRIVY_APP_ID, PRIVY_APP_SECRET and <SEAT>_ORACLE_PRIVY_{ADDRESS,WALLET_ID} (LAUNCH_SEAT, default RWA: the
// seat that holds Base test ETH), and OPENING_LIFECYCLE_MODULE (required; no default). The seat is the opening's admin and team for this testnet example.
// forge simulates the whole install against the live chain and writes its steps; each is then checked, signed and
// confirmed in order. The first problem stops everything. Pattern: scripts/ops/launch-lending-market.mjs.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, http, keccak256, parseAbi } from 'viem'

const BROADCAST = process.argv.includes('--broadcast')
const die = (m) => { console.error(`✗ ${m}`); process.exit(1) }
const RPC = 'https://base-sepolia-rpc.publicnode.com'
const ROOT = new URL('../..', import.meta.url).pathname
const module = process.env.OPENING_LIFECYCLE_MODULE?.trim()
if (!module || !/^0x[0-9a-fA-F]{40}$/.test(module)) die('OPENING_LIFECYCLE_MODULE must be an explicit lifecycle module address')
const seat = process.env.LAUNCH_SEAT ?? 'RWA'
const owner = process.env[`${seat}_ORACLE_PRIVY_ADDRESS`]?.trim()
const walletId = process.env[`${seat}_ORACLE_PRIVY_WALLET_ID`]?.trim()
const { PRIVY_APP_ID: appId, PRIVY_APP_SECRET: appSecret } = process.env
if (!owner || !walletId || !appId || !appSecret) die(`Privy isn't set up for the ${seat} seat in this env file`)

// The testnet example: 1,000 NFS at about $0.10 (about $100 can pair), opens at $20, $50 per wallet,
// pairing open 7 days, team locked 90 days after opening.
const TERMS = {
  OPENING_TEAM_TOKENS: String(1_000n * 10n ** 18n),
  OPENING_TICK_QUOTE_FIRST: '299340',
  OPENING_MIN_FILL: '20000000',
  OPENING_WALLET_CAP: '50000000',
  OPENING_WINDOW_SECONDS: String(7 * 86400),
  OPENING_LOCK_SECONDS: String(90 * 86400),
}

const pub = createPublicClient({ transport: http(RPC) })
if (await pub.getChainId() !== 84532) die('not the Base test network')
console.log(`· Base test network, signing as ${owner} (Privy ${seat} seat)`)

// 1. Simulate everything against the current chain. forge is never given a key and never broadcasts.
const env = { PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}`, HOME: process.env.HOME, OPENING_OWNER: owner, OPENING_GUARDIAN: owner, OPENING_LIFECYCLE_MODULE: module, ...TERMS }
const sim = spawnSync('forge', ['script', 'contracts-v4/script/DeployMarketOpening.s.sol:DeployMarketOpening', '--rpc-url', RPC, '--sender', owner], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64e6 })
const out = `${sim.stdout}${sim.stderr}`
if (sim.status !== 0 || !out.includes('LAUNCH_OK')) die(`the check failed, nothing was sent\n${out.split('\n').slice(-15).join('\n')}`)
const said = Object.fromEntries([...out.matchAll(/^ {2}([a-z_0-9]+) (\S+)$/gm)].map((m) => [m[1], m[2]]))
const run = out.match(/saved to: (\S+dry-run\S*\.json)/)?.[1]
if (!run) die('could not find the simulated steps')
const steps = JSON.parse(readFileSync(run, 'utf8')).transactions.map((t) => ({
  name: `${t.contractName ?? 'deterministic deployer'}${t.transactionType === 'CREATE' ? ' (new)' : `.${(t.function ?? 'create2').split('(')[0]}`}`,
  predicted: t.transactionType === 'CREATE' ? t.contractAddress : null,
  ...t.transaction,
}))

// 2. The steps must be exactly the install: ours, in order, carrying no ETH.
const nonce = await pub.getTransactionCount({ address: owner })
if (nonce !== await pub.getTransactionCount({ address: owner, blockTag: 'pending' })) die('this wallet has something in progress; wait for it to finish')
steps.forEach((s, i) => {
  if (s.from.toLowerCase() !== owner.toLowerCase() || BigInt(s.value ?? 0) !== 0n || Number(s.chainId) !== 84532 || Number(s.nonce) !== nonce + i) die(`step ${i + 1} isn't what was expected`)
})
const fees = await pub.estimateFeesPerGas()
const gas = steps.reduce((n, s) => n + BigInt(s.gas), 0n)
const balance = await pub.getBalance({ address: owner })
steps.forEach((s, i) => console.log(`  ${String(i + 1).padStart(2)}. ${s.name}`))
console.log(`· ${steps.length} steps. Opening ${said.opening}, cap $${(Number(said.cap_usdc_raw) / 1e6).toFixed(2)}`)
console.log(`· fees at most ${Number(gas * fees.maxFeePerGas) / 1e18} test ETH, wallet has ${Number(balance) / 1e18}`)
if (balance < gas * fees.maxFeePerGas) die('not enough test ETH')
if (!BROADCAST) { console.log('✓ ready. Nothing was sent.'); process.exit(0) }

// 3. Sign and send one at a time. Estimating first catches a failure before it is sent or paid for.
const { PrivyClient } = await import('@privy-io/server-auth')
const { createViemAccount } = await import('@privy-io/server-auth/viem')
const auth = process.env[`${seat}_ORACLE_PRIVY_AUTH_KEY`]
const privy = auth ? new PrivyClient(appId, appSecret, { walletApi: { authorizationPrivateKey: auth } }) : new PrivyClient(appId, appSecret)
const account = await createViemAccount({ walletId, address: owner, privy })
const done = []
const log = `${ROOT}tmp/market-opening-launch-${Date.now()}.json`
mkdirSync(`${ROOT}tmp`, { recursive: true })
const save = (extra = {}) => writeFileSync(log, JSON.stringify({ chainId: 84532, owner, ...said, steps: done, ...extra }, null, 2))
for (const [i, s] of steps.entries()) {
  const at = `${i + 1}/${steps.length} ${s.name}`
  try {
    const tx = { to: s.to ?? undefined, data: s.input ?? s.data, value: 0n, nonce: nonce + i }
    let est
    for (let n = 1; est === undefined; n++) {
      try { est = await pub.estimateGas({ account: owner, ...tx }) }
      catch (e) { if (n === 6) throw e; await new Promise((r) => setTimeout(r, 3000)) }
    }
    const f = await pub.estimateFeesPerGas()
    const raw = await account.signTransaction({ ...tx, chainId: 84532, type: 'eip1559', gas: est * 13n / 10n, maxFeePerGas: f.maxFeePerGas, maxPriorityFeePerGas: f.maxPriorityFeePerGas })
    const hash = keccak256(raw)
    done.push({ name: s.name, hash, status: 'sent' }); save()
    await pub.sendRawTransaction({ serializedTransaction: raw })
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000, confirmations: 2 })
    Object.assign(done.at(-1), { status: rc.status, block: Number(rc.blockNumber) }); save()
    if (rc.status !== 'success') throw new Error(`reverted: ${hash}`)
    if (s.predicted && rc.contractAddress?.toLowerCase() !== s.predicted.toLowerCase()) throw new Error(`landed at ${rc.contractAddress}, expected ${s.predicted}`)
    console.log(`✓ ${at}`)
  } catch (e) {
    save({ stoppedAt: at })
    die(`stopped at ${at}: ${e.shortMessage ?? e.message}\n  Don't run it again. The steps so far are in ${log}`)
  }
}

// 4. Read the installed opening back from the chain.
const ABI = parseAbi([
  'function phase() view returns (uint8)', 'function engine() view returns (address)', 'function cap() view returns (uint256)',
  'function closesAt() view returns (uint64)', 'function activated() view returns (bool)', 'function owner() view returns (address)',
  'function opening() view returns (address)',
])
const read = (address, functionName) => pub.readContract({ address, abi: ABI, functionName })
const [phase, engine, cap, closesAt] = await Promise.all(['phase', 'engine', 'cap', 'closesAt'].map((f) => read(said.opening, f)))
const [active, engineOwner, hookOpening] = await Promise.all([read(said.engine, 'activated'), read(said.engine, 'owner'), read(said.hook, 'opening')])
const right = Number(phase) === 2 && engine.toLowerCase() === said.engine.toLowerCase() && active
  && engineOwner.toLowerCase() === said.opening.toLowerCase() && hookOpening.toLowerCase() === said.opening.toLowerCase()
save({ verified: { right, phase: Number(phase), cap: String(cap), closesAt: Number(closesAt) } })
if (!right) die(`it installed, but reads back wrong. See ${log}`)
console.log(`✓ READY FOR PAIRING: cap $${(Number(cap) / 1e6).toFixed(2)}, closes ${new Date(Number(closesAt) * 1000).toISOString()}`)
console.log(`  opening ${said.opening}\n  engine  ${said.engine}\n  hook    ${said.hook}\n  token   ${said.token}\n  steps   ${log}`)
