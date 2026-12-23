#!/usr/bin/env node
// Mirror the REAL Robinhood mainnet Chainlink stock price into the testnet TEST ONLY feed.
// Reads mainnet with no keys; writes testnet through stock-testnet.mjs push-price (RWA_ORACLE Privy seat).
// Pushes when mainnet publishes a new round, or — only while the testnet market is in session — when the
// testnet copy is about to go stale and the real round is still inside its own 24h heartbeat.
// Run: node --env-file=<privy env> scripts/ops/stock-relay.mjs TSLA [--dry-run]
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPublicClient, formatUnits, http, parseAbi } from 'viem'
import { ROOT, json } from './privy-forge-run.mjs'
import { MAINNET_STOCKS } from './lib/stock-mainnet.mjs'
import { check } from './lib/stock-testnet.mjs'

const MAINNET_RPC = 'https://rpc.mainnet.chain.robinhood.com'
const TESTNET_RPC = 'https://rpc.testnet.chain.robinhood.com'
const TESTNET = Object.freeze({ TSLA: { feed: '0x090D687635a5928F6a8338390fF8bdB7F2A759D5', mark: '0x361B5e427828A994891f763ba2384fA17e83Bf64' } })
const CLOSED = 3 // MintwareMarketSessions.Session.Closed
const KEEPALIVE_AFTER = 45 * 60 // testnet mark maxAge is 1h in session
const REAL_MAX_AGE = 26 * 3600 // Chainlink heartbeat 24h + margin; never refresh a price the source has abandoned
const LIFI_MAX_BPS = 200n // skip a push when Chainlink and LI.FI disagree by more than 2%
const ABI = parseAbi([
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'function decimals() view returns (uint8)',
  'function session() view returns (uint8)',
])

// LI.FI is an off-chain aggregator price: a sanity check on the Chainlink answer, never the pushed value.
export function crossCheck(chainlinkAnswer8, lifiPriceUsd, maxBps = LIFI_MAX_BPS) {
  if (typeof lifiPriceUsd !== 'string' || !/^\d+(\.\d+)?$/.test(lifiPriceUsd)) return { ok: true, checked: false, reason: 'LI.FI price unavailable' }
  const [w, f = ''] = lifiPriceUsd.split('.')
  const lifi = BigInt(w + (f + '00000000').slice(0, 8))
  if (lifi <= 0n) return { ok: true, checked: false, reason: 'LI.FI price unavailable' }
  const diff = chainlinkAnswer8 > lifi ? chainlinkAnswer8 - lifi : lifi - chainlinkAnswer8
  const bps = diff * 10000n / lifi
  return { ok: bps <= maxBps, checked: true, bps, lifi: formatUnits(lifi, 8), reason: bps <= maxBps ? 'LI.FI agrees' : `LI.FI disagrees by ${bps} bps` }
}

async function lifiPrice(token) {
  try {
    const r = await fetch(`https://li.quest/v1/token?chain=4663&token=${token}`, { signal: AbortSignal.timeout(10_000) })
    if (!r.ok) return undefined
    const j = await r.json()
    return j?.chainId === 4663 && String(j?.address).toLowerCase() === token.toLowerCase() ? j.priceUSD : undefined
  } catch { return undefined }
}

export function decide({ now, real, copy, testnetSession, lastMirroredRound }) {
  if (real.answer <= 0n) return { push: false, reason: 'real feed has no positive answer' }
  if (real.round !== lastMirroredRound) return { push: true, reason: 'new mainnet round' }
  if (testnetSession === CLOSED) return { push: false, reason: 'testnet market closed; no keep-alive' }
  if (now - real.updatedAt > REAL_MAX_AGE) return { push: false, reason: 'real feed older than its heartbeat window' }
  if (now - copy.updatedAt < KEEPALIVE_AFTER) return { push: false, reason: 'testnet copy fresh' }
  return { push: true, reason: 'keep-alive in session' }
}

const ticker = process.argv[2]
const dryRun = process.argv.includes('--dry-run')
const stateFile = resolve(ROOT, 'tmp', `stock-relay-${ticker}.json`)
const logFile = resolve(ROOT, 'tmp', 'stock-relay.log')
const log = msg => { const line = `${new Date().toISOString()} ${ticker} ${msg}`; console.log(line); appendFileSync(logFile, line + '\n') }

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  try {
    check(Object.hasOwn(MAINNET_STOCKS, ticker ?? '') && Object.hasOwn(TESTNET, ticker), 'usage: stock-relay.mjs TSLA [--dry-run]')
    mkdirSync(resolve(ROOT, 'tmp'), { recursive: true })
    const main = createPublicClient({ transport: http(MAINNET_RPC) })
    const test = createPublicClient({ transport: http(TESTNET_RPC) })
    check(await main.getChainId() === 4663 && await test.getChainId() === 46630, 'RPC chain mismatch')
    const src = MAINNET_STOCKS[ticker].feed, dst = TESTNET[ticker]
    check(await main.readContract({ address: src, abi: ABI, functionName: 'decimals' }) === 8
      && await test.readContract({ address: dst.feed, abi: ABI, functionName: 'decimals' }) === 8, 'feed decimals differ')
    const [round, answer, , updatedAt] = await main.readContract({ address: src, abi: ABI, functionName: 'latestRoundData' })
    const [, copyAnswer, , copyAt] = await test.readContract({ address: dst.feed, abi: ABI, functionName: 'latestRoundData' })
    const testnetSession = Number(await test.readContract({ address: dst.mark, abi: ABI, functionName: 'session' }))
    let state = {}
    try { state = JSON.parse(readFileSync(stateFile, 'utf8')) } catch {}
    const now = BigInt(Math.floor(Date.now() / 1000))
    const d = decide({ now, real: { round, answer, updatedAt }, copy: { answer: copyAnswer, updatedAt: copyAt },
      testnetSession, lastMirroredRound: state.round === undefined ? undefined : BigInt(state.round) })
    const price = formatUnits(answer, 8)
    if (!d.push) { log(`skip $${price}: ${d.reason}`); process.exit(0) }
    const x = crossCheck(answer, await lifiPrice(MAINNET_STOCKS[ticker].token))
    const xs = x.checked ? `${x.reason} (LI.FI $${x.lifi}, ${x.bps} bps)` : `${x.reason}; Chainlink only`
    if (!x.ok) { log(`skip $${price}: ${d.reason}, but ${xs}`); process.exit(0) }
    if (dryRun) { log(`would push $${price}: ${d.reason}; ${xs}`); process.exit(0) }
    const r = spawnSync(process.execPath, [resolve(ROOT, 'scripts/ops/stock-testnet.mjs'), 'push-price', dst.feed, '--price', price, '--broadcast'],
      { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 600_000 })
    if (r.status !== 0) { log(`push FAILED $${price} (${d.reason}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' | ')}`); process.exit(1) }
    writeFileSync(stateFile, json({ round, answer, realUpdatedAt: updatedAt, pushedAt: now }) + '\n')
    log(`pushed $${price} (${d.reason}; ${xs}); mainnet round ${round}`)
  } catch (e) {
    log(`error: ${e.shortMessage ?? e.message}`)
    process.exit(1)
  }
}
