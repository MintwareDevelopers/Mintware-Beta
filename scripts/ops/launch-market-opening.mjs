#!/usr/bin/env node
// Installs a market opening on Base Sepolia from an issuer's terms, signed by a Privy server wallet. No private key is
// typed, read or stored: Privy signs each step inside its own service.
//
//   node --env-file=<Privy env file> scripts/ops/launch-market-opening.mjs --terms config/openings/<slug>.json
//   ... add --broadcast to install it on the TEST network; without it, it checks only and sends nothing.
//   ... add --finish <opening> --adapters <idle0>,<idle1> once the issuer has committed its tokens (start prints it).
//
// Needs PRIVY_APP_ID, PRIVY_APP_SECRET and <SEAT>_ORACLE_PRIVY_{ADDRESS,WALLET_ID} (LAUNCH_SEAT, default RWA: the
// seat that holds Base test ETH), and OPENING_LIFECYCLE_MODULE (required; no default). The seat is the opening's admin only. The terms file names the team: the issuer's
// own wallet, which alone commits the tokens and alone gets them back or its locked share. When the team is the seat
// itself (the testnet example, the default with no --terms) the whole install runs at once; otherwise it runs in two
// parts around the issuer's commit: start (idle adapters, opening, hook), then --finish (engine + binding).
// forge simulates each part against the live chain and writes its steps; each is then checked, signed and
// confirmed in order. The first problem stops everything. Afterwards it prints the config rows to add, so the page
// and the agents pick the opening up. Pattern: scripts/ops/launch-lending-market.mjs.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, getAddress, http, isAddress, keccak256, parseAbi, parseUnits } from 'viem'

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined }
const BROADCAST = process.argv.includes('--broadcast')
const FINISH = arg('--finish')
const ADAPTERS = (arg('--adapters') ?? '').split(',').filter(Boolean)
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

// The terms, in plain units. The example (no --terms): 1,000 NFS at $0.10 (about $100 can pair), opens at $20,
// $50 per wallet, pairing open 7 days, team locked 90 days after opening, team = the seat.
const EXAMPLE = { slug: 'northfield-solar', name: 'Northfield Solar', symbol: 'NFS', example: true, teamTokens: '1000', priceUsdc: '0.10',
  minFillUsdc: '20', walletCapUsdc: '50', windowDays: 7, lockDays: 90 }
const termsFile = arg('--terms')
const T = termsFile ? JSON.parse(readFileSync(termsFile, 'utf8')) : { ...EXAMPLE, team: owner }
const team = T.team && isAddress(T.team) ? getAddress(T.team) : die('the terms need the team: the issuer\'s own wallet address')
if (T.token !== undefined && !isAddress(T.token)) die('token must be an address, or left out for an example test token')
if (!/^[a-z0-9-]+$/.test(T.slug ?? '')) die('slug must be lowercase letters, numbers and dashes')
const price = Number(T.priceUsdc), teamTokens = parseUnits(String(T.teamTokens), 18)
const minFill = parseUnits(String(T.minFillUsdc), 6), walletCap = parseUnits(String(T.walletCapUsdc), 6)
if (!(price > 0) || teamTokens <= 0n || minFill <= 0n || walletCap <= 0n) die('price, tokens, minimum and wallet limit must all be above zero')
if (!(T.windowDays >= 1 && T.windowDays <= 60)) die('pairing must stay open between 1 and 60 days')
if (!(T.lockDays >= 90)) die('the team lock is at least 90 days')
// Opening price as a tick, for when USDC (6 dp) sorts before the token (18 dp): token raw per USDC raw = 1e12 / price.
const tick = Math.round(Math.log(1e12 / price) / Math.log(1.0001))
const capUsdc = Number(T.teamTokens) * price
if (Number(T.minFillUsdc) > capUsdc) die(`the minimum ($${T.minFillUsdc}) is above what can pair at this price (about $${capUsdc.toFixed(2)})`)
const sameSeat = team.toLowerCase() === owner.toLowerCase()
const stage = FINISH ? 'finish' : sameSeat ? 'all' : 'start'
if (FINISH && !isAddress(FINISH)) die('--finish needs the opening address')
if (FINISH && (ADAPTERS.length !== 2 || !ADAPTERS.every((a) => isAddress(a)))) die('--finish needs --adapters <idle0>,<idle1> from the start run')
const TERMS = {
  OPENING_TEAM: team,
  ...(T.token ? { OPENING_TOKEN: getAddress(T.token) } : { OPENING_TOKEN_NAME: `${T.name} (test)`, OPENING_TOKEN_SYMBOL: T.symbol }),
  OPENING_TEAM_TOKENS: String(teamTokens),
  OPENING_TICK_QUOTE_FIRST: String(tick),
  OPENING_MIN_FILL: String(minFill),
  OPENING_WALLET_CAP: String(walletCap),
  OPENING_WINDOW_SECONDS: String(T.windowDays * 86400),
  OPENING_LOCK_SECONDS: String(T.lockDays * 86400),
  OPENING_STAGE: stage,
  ...(FINISH ? { OPENING_ADDRESS: getAddress(FINISH), OPENING_ADAPTER0: getAddress(ADAPTERS[0]), OPENING_ADAPTER1: getAddress(ADAPTERS[1]) } : {}),
}
console.log(`· ${T.name}: ${T.teamTokens} ${T.symbol} at $${T.priceUsdc} (about $${capUsdc.toFixed(2)} can pair), opens at $${T.minFillUsdc}, $${T.walletCapUsdc} per wallet, ${T.windowDays} days to pair, team locked ${T.lockDays} days`)
console.log(`· team ${team}${sameSeat ? ' (the seat itself: example install)' : ' (the issuer)'}; stage: ${stage}`)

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
console.log(`· ${steps.length} steps. Opening ${said.opening}${said.cap_usdc_raw ? `, cap $${(Number(said.cap_usdc_raw) / 1e6).toFixed(2)}` : ''}`)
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
  'function opening() view returns (address)', 'function team() view returns (address)', 'function admin() view returns (address)',
])
const read = (address, functionName) => pub.readContract({ address, abi: ABI, functionName })
const [phase, cap, closesAt, onTeam, onAdmin] = await Promise.all(['phase', 'cap', 'closesAt', 'team', 'admin'].map((f) => read(said.opening, f)))
const hookOpening = await read(said.hook, 'opening')
let right = onTeam.toLowerCase() === team.toLowerCase() && onAdmin.toLowerCase() === owner.toLowerCase() && hookOpening.toLowerCase() === said.opening.toLowerCase()
if (stage === 'start') right &&= Number(phase) === 0
else {
  const [engine, active, engineOwner] = await Promise.all([read(said.opening, 'engine'), read(said.engine, 'activated'), read(said.engine, 'owner')])
  right &&= Number(phase) === 2 && engine.toLowerCase() === said.engine.toLowerCase() && active && engineOwner.toLowerCase() === said.opening.toLowerCase()
}
save({ verified: { right, phase: Number(phase), cap: String(cap), closesAt: Number(closesAt) } })
if (!right) die(`it installed, but reads back wrong. See ${log}`)

// 5. The config rows to add, so the opening's page, its deadline checks and the agents pick it up.
const first = done.find((d) => d.block)?.block
const block = first ?? Number(await pub.getBlockNumber())
const row = async (address, note) => ({ address: getAddress(address), runtimeCodeHash: keccak256(await pub.getCode({ address })), chainId: 84532,
  status: 'testnet, internal-audit-only', deployBlock: block, note })
const key = T.slug.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join('')
const parts = stage === 'start' ? { Opening: said.opening, Hook: said.hook, Token: said.token, IdleAdapter0: said.idle0, IdleAdapter1: said.idle1 }
  : stage === 'finish' ? { Engine: said.engine }
  : { Opening: said.opening, Hook: said.hook, Token: said.token, Engine: said.engine, IdleAdapter0: said.idle0, IdleAdapter1: said.idle1 }
const deployRows = {}
for (const [name, address] of Object.entries(parts)) deployRows[`MarketOpening_${key}_${name}`] = await row(address, `${T.name} market opening, team ${team}.`)
console.log(`\n— config/deployments.json → testnet["base-sepolia"]:\n${JSON.stringify(deployRows, null, 2)}`)
if (stage !== 'finish') console.log(`\n— lib/openings/openings.ts → OPENINGS:\n${JSON.stringify({ slug: T.slug, name: T.name, symbol: T.symbol, kind: T.kind ?? 'Market opening',
  blurb: T.blurb ?? '', example: !!T.example, live: { chainId: 84532, opening: getAddress(said.opening), deployBlock: block, explorer: 'https://sepolia.basescan.org' } }, null, 2)}`)
if (stage !== 'start') console.log(`\n— config/agentic/operations.json (copy "owners" from an existing entry):\n${JSON.stringify({ id: `${T.slug}-opening`, chainId: 84532, kind: 'opening',
  name: `${T.name} opening${T.example ? ' (example)' : ''}`, href: `/app/openings/${T.slug}`, address: getAddress(said.opening), skills: [{ name: 'deadlines', cadenceSecs: 3600 }] }, null, 2)}`)
if (stage === 'start') {
  console.log(`\n✓ OPENING CREATED. Next, the issuer commits its ${T.teamTokens} ${T.symbol} from ${team}:`)
  console.log(`  add the rows above and deploy, then the issuer opens /app/openings/${T.slug} with that wallet and presses "Put up your tokens".`)
  console.log(`  Pairing closes ${new Date(Number(closesAt) * 1000).toISOString()} whether or not it has committed, so it should commit soon.`)
  console.log(`  Then run this again with --finish ${said.opening} --adapters ${said.idle0},${said.idle1}`)
} else {
  console.log(`\n✓ READY FOR PAIRING: cap $${(Number(cap) / 1e6).toFixed(2)}, closes ${new Date(Number(closesAt) * 1000).toISOString()}`)
  console.log(`  opening ${said.opening}\n  engine  ${said.engine}\n  steps   ${log}`)
}
