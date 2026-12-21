#!/usr/bin/env node
// Deploys the pinned MarketEngine lifecycle module on a test network (Base Sepolia by default, or Robinhood testnet
// with CHAIN=46630), signed by a Privy server wallet. No private key is
// typed, read or stored: Privy signs inside its own service.
//
//   node --env-file=<Privy env file> scripts/ops/deploy-lifecycle-module.mjs              check only, sends nothing
//   node --env-file=<Privy env file> scripts/ops/deploy-lifecycle-module.mjs --broadcast  deploy on the TEST network
//
// Needs PRIVY_APP_ID, PRIVY_APP_SECRET and <SEAT>_ORACLE_PRIVY_{ADDRESS,WALLET_ID} (LAUNCH_SEAT, default RWA).
// The check runs the creation code with eth_call and refuses unless the returned runtime code hashes to the pin the
// current engines require. Pattern: scripts/ops/launch-market-opening.mjs.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createPublicClient, http, keccak256 } from 'viem'

const PIN = '0x73f9526227553d3c05e051c3d7cfe7cfe889bb295c0e068b640037b272e19be1'
const die = (m) => { console.error(`✗ ${m}`); process.exit(1) }
const CHAINS = { 84532: ['Base test network', 'https://base-sepolia-rpc.publicnode.com'], 46630: ['Robinhood test network', 'https://rpc.testnet.chain.robinhood.com'] }
const CHAIN = Number(process.env.CHAIN ?? 84532)
if (!CHAINS[CHAIN]) die(`CHAIN must be one of ${Object.keys(CHAINS).join(', ')}`)
const [NAME, DEFAULT_RPC] = CHAINS[CHAIN]
const RPC = process.env.RPC ?? DEFAULT_RPC
const BROADCAST = process.argv.includes('--broadcast')
const ROOT = fileURLToPath(new URL('../..', import.meta.url))

const seat = process.env.LAUNCH_SEAT ?? 'RWA'
const owner = process.env[`${seat}_ORACLE_PRIVY_ADDRESS`]?.trim()
const walletId = process.env[`${seat}_ORACLE_PRIVY_WALLET_ID`]?.trim()
const { PRIVY_APP_ID: appId, PRIVY_APP_SECRET: appSecret } = process.env
if (!owner || !walletId || !appId || !appSecret) die(`Privy isn't set up for the ${seat} seat in this env file`)

const creation = readFileSync(`${ROOT}contracts-v4/script/data/MintwareMarketLifecycleModuleV2.creation.hex`, 'utf8').trim()
if (!/^0x[0-9a-fA-F]+$/.test(creation)) die('creation code file is not hex')

const pub = createPublicClient({ transport: http(RPC) })
if (await pub.getChainId() !== CHAIN) die(`RPC is not the ${NAME}`)
console.log(`· ${NAME}, signing as ${owner} (Privy ${seat} seat)`)

// 1. Run the creation code without sending it: the result is the runtime code that would be deployed.
const { data: runtime } = await pub.call({ account: owner, data: creation })
if (!runtime || runtime === '0x') die('creation code returned no runtime code')
const hash = keccak256(runtime)
if (hash !== PIN) die(`runtime hash ${hash} differs from the engine pin ${PIN}`)
console.log(`· runtime ${(runtime.length - 2) / 2} bytes, hash matches the engine pin`)

const nonce = await pub.getTransactionCount({ address: owner })
if (nonce !== await pub.getTransactionCount({ address: owner, blockTag: 'pending' })) die('this wallet has something in progress; wait for it to finish')
const gas = await pub.estimateGas({ account: owner, data: creation })
const fees = await pub.estimateFeesPerGas()
const balance = await pub.getBalance({ address: owner })
const cost = (gas * 13n / 10n) * fees.maxFeePerGas
console.log(`· fees at most ${Number(cost) / 1e18} test ETH, wallet has ${Number(balance) / 1e18}`)
if (balance < cost) die('not enough test ETH')
if (!BROADCAST) { console.log('✓ ready. Nothing was sent.'); process.exit(0) }

// 2. Sign and send.
const { PrivyClient } = await import('@privy-io/server-auth')
const { createViemAccount } = await import('@privy-io/server-auth/viem')
const auth = process.env[`${seat}_ORACLE_PRIVY_AUTH_KEY`]
const privy = auth ? new PrivyClient(appId, appSecret, { walletApi: { authorizationPrivateKey: auth } }) : new PrivyClient(appId, appSecret)
const account = await createViemAccount({ walletId, address: owner, privy })
const raw = await account.signTransaction({
  data: creation, value: 0n, nonce, chainId: CHAIN, type: 'eip1559',
  gas: gas * 13n / 10n, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
})
const tx = keccak256(raw)
mkdirSync(`${ROOT}tmp`, { recursive: true })
const log = `${ROOT}tmp/lifecycle-module-deploy-${CHAIN}-${Date.now()}.json`
const save = (o) => writeFileSync(log, JSON.stringify({ chainId: CHAIN, owner, tx, ...o }, null, 2))
save({ status: 'sent' })
await pub.sendRawTransaction({ serializedTransaction: raw })
const rc = await pub.waitForTransactionReceipt({ hash: tx, timeout: 120_000, confirmations: 2 })
if (rc.status !== 'success') { save({ status: rc.status }); die(`reverted: ${tx}`) }

// 3. Read the deployed code back from the chain.
const code = await pub.getCode({ address: rc.contractAddress })
const onchain = code ? keccak256(code) : null
save({ status: 'success', block: Number(rc.blockNumber), module: rc.contractAddress, codehash: onchain })
if (onchain !== PIN) die(`deployed, but codehash ${onchain} differs from the pin. See ${log}`)
console.log(`✓ lifecycle module ${rc.contractAddress}\n  tx ${tx} (block ${rc.blockNumber})\n  codehash ${onchain}\n  record ${log}`)
