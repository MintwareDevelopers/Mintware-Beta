#!/usr/bin/env node
// Opens the Base Sepolia WBTC/USDC test market that lends its spare dollars on Aave, signed by a Privy server
// wallet. No private key is typed, read or stored: Privy signs each step inside its own service.
//
//   node --env-file=<Privy env file> scripts/ops/launch-lending-market.mjs              check only, sends nothing
//   node --env-file=<Privy env file> scripts/ops/launch-lending-market.mjs --broadcast  open it on the TEST network
//   LAUNCH_REHEARSAL_RPC=http://127.0.0.1:<port> ... --broadcast                        same, on a private copy
//
// Requires MARKET_LIFECYCLE_MODULE (explicit current-source module; no default).
// Requires LAUNCH_AAVE_ERC4626_VAULT: verified Base Sepolia static-aToken ERC-4626 wrapper over test USDC.
// Needs PRIVY_APP_ID, PRIVY_APP_SECRET and <SEAT>_ORACLE_PRIVY_{ADDRESS,WALLET_ID} (LAUNCH_SEAT, default RWA: the
// seat that holds Base test ETH). forge simulates the whole launch against the live chain and writes its steps;
// each is then checked, signed and confirmed in order. The first problem stops everything.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, http, keccak256, parseAbi } from 'viem'

const BROADCAST = process.argv.includes('--broadcast')
const die = (m) => { console.error(`✗ ${m}`); process.exit(1) }
const local = process.env.LAUNCH_REHEARSAL_RPC
if (local && !/^http:\/\/127\.0\.0\.1:\d+$/.test(local)) die('LAUNCH_REHEARSAL_RPC must be a local copy')
const RPC = local ?? 'https://base-sepolia-rpc.publicnode.com'
const ROOT = new URL('../..', import.meta.url).pathname
const SCRIPT = 'LaunchLendingMarket.s.sol'
const module = process.env.MARKET_LIFECYCLE_MODULE?.trim()
if (!/^0x[0-9a-fA-F]{40}$/.test(module ?? '') || /^0x0{40}$/.test(module)) die('MARKET_LIFECYCLE_MODULE is required; use the current MintwareMarketLifecycleModule_v4 record')
const yieldVault = process.env.LAUNCH_AAVE_ERC4626_VAULT?.trim()
if (!/^0x[0-9a-fA-F]{40}$/.test(yieldVault ?? '') || /^0x0{40}$/.test(yieldVault)) die('LAUNCH_AAVE_ERC4626_VAULT must name a verified static-aToken ERC-4626 wrapper over test USDC')
const seat = process.env.LAUNCH_SEAT ?? 'RWA'
const owner = process.env[`${seat}_ORACLE_PRIVY_ADDRESS`]?.trim()
const walletId = process.env[`${seat}_ORACLE_PRIVY_WALLET_ID`]?.trim()
const { PRIVY_APP_ID: appId, PRIVY_APP_SECRET: appSecret } = process.env
if (!owner || !walletId || !appId || !appSecret) die(`Privy isn't set up for the ${seat} seat in this env file`)

const pub = createPublicClient({ transport: http(RPC) })
if (await pub.getChainId() !== 84532) die('not the Base test network')
console.log(`· ${local ? 'PRIVATE COPY' : 'Base test network'}, signing as ${owner} (Privy ${seat} seat)`)

// 1. Simulate everything against the current chain. forge is never given a key and never broadcasts.
const env = { PATH: `${process.env.HOME}/.foundry/bin:${process.env.PATH}`, HOME: process.env.HOME, LAUNCH_OWNER: owner, MARKET_LIFECYCLE_MODULE: module, LAUNCH_AAVE_ERC4626_VAULT: yieldVault }
const sim = spawnSync('forge', ['script', `contracts-v4/script/${SCRIPT}:LaunchLendingMarket`, '--rpc-url', RPC, '--sender', owner], { cwd: ROOT, env, encoding: 'utf8', maxBuffer: 64e6 })
const out = `${sim.stdout}${sim.stderr}`
if (sim.status !== 0 || !out.includes('LAUNCH_OK')) die(`the check failed, nothing was sent\n${out.split('\n').slice(-12).join('\n')}`)
const said = Object.fromEntries([...out.matchAll(/^ {2}([a-z_0-9]+) (\S+)$/gm)].map((m) => [m[1], m[2]]))
const run = out.match(/saved to: (\S+dry-run\S*\.json)/)?.[1]
if (!run) die('could not find the simulated steps')
const steps = JSON.parse(readFileSync(run, 'utf8')).transactions.map((t) => ({
  name: `${t.contractName ?? 'token'}${t.transactionType === 'CREATE' ? ' (new)' : `.${(t.function ?? 'call').split('(')[0]}`}`,
  predicted: t.transactionType === 'CREATE' ? t.contractAddress : null,
  ...t.transaction,
}))

// 2. The steps must be exactly the launch: ours, in order, carrying no ETH.
const nonce = await pub.getTransactionCount({ address: owner })
if (nonce !== await pub.getTransactionCount({ address: owner, blockTag: 'pending' })) die('this wallet has something in progress; wait for it to finish')
steps.forEach((s, i) => {
  if (s.from.toLowerCase() !== owner.toLowerCase() || BigInt(s.value ?? 0) !== 0n || Number(s.chainId) !== 84532 || Number(s.nonce) !== nonce + i) die(`step ${i + 1} isn't what was expected`)
})
const fees = await pub.estimateFeesPerGas()
const gas = steps.reduce((n, s) => n + BigInt(s.gas), 0n)
const balance = await pub.getBalance({ address: owner })
console.log(`· ${steps.length} steps. $${said.nav_usdc} in the market, $${said.lent_usdc} lent, Bitcoin at $${said.btc_price_usd}`)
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
const log = `${ROOT}tmp/lending-market-${local ? 'rehearsal' : 'launch'}-${Date.now()}.json`
mkdirSync(`${ROOT}tmp`, { recursive: true })
const save = (extra = {}) => writeFileSync(log, JSON.stringify({ chainId: 84532, owner, ...said, steps: done, ...extra }, null, 2))
for (const [i, s] of steps.entries()) {
  const at = `${i + 1}/${steps.length} ${s.name}`
  try {
    const tx = { to: s.to ?? undefined, data: s.input ?? s.data, value: 0n, nonce: nonce + i }
    // A public RPC can answer from a node that hasn't seen the last step yet, so give it a few tries.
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
    const rc = await pub.waitForTransactionReceipt({ hash, timeout: 120_000, confirmations: local ? 1 : 2 })
    Object.assign(done.at(-1), { status: rc.status, block: Number(rc.blockNumber) }); save()
    if (rc.status !== 'success') throw new Error(`reverted: ${hash}`)
    if (s.predicted && rc.contractAddress?.toLowerCase() !== s.predicted.toLowerCase()) throw new Error(`landed at ${rc.contractAddress}, expected ${s.predicted}`)
    console.log(`✓ ${at}`)
  } catch (e) {
    save({ stoppedAt: at })
    die(`stopped at ${at}: ${e.shortMessage ?? e.message}\n  Don't run it again. The steps so far are in ${log}`)
  }
}

// 4. Read the open market back from the chain.
const ABI = parseAbi(['function activated() view returns (bool)', 'function owner() view returns (address)', 'function totalNav() view returns (uint256)', 'function positionLiquidity() view returns (uint128)', 'function adapter1() view returns (address)', 'function totalAssets() view returns (uint256)'])
const read = (address, functionName) => pub.readContract({ address, abi: ABI, functionName })
const [open, who, nav, pool, lender] = await Promise.all(['activated', 'owner', 'totalNav', 'positionLiquidity', 'adapter1'].map((f) => read(said.engine, f)))
const lent = await read(lender, 'totalAssets')
const codehash = keccak256(await pub.getCode({ address: said.engine }))
const right = open && who.toLowerCase() === owner.toLowerCase() && pool > 0n && lent * 10n >= nav && lender.toLowerCase() === said.lender_adapter.toLowerCase() && codehash === said.codehash
save({ verified: { right, nav: String(nav), lent: String(lent), codehash } })
if (!right) die(`it opened, but reads back wrong. See ${log}`)
console.log(`✓ OPEN${local ? ' (on the private copy)' : ''}: $${(Number(nav) / 1e6).toFixed(2)} in it, $${(Number(lent) / 1e6).toFixed(2)} lent on Aave`)
console.log(`  engine ${said.engine}\n  pool   ${said.pool_id}\n  steps  ${log}\n  Not listed on the site yet.`)
