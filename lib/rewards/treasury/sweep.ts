// =============================================================================
// lib/treasury/sweep.ts
//
// Two related treasury jobs live here:
//
// 1. runSweep()          — generic treasury ERC-20 → native ETH sweep
// 2. runNormalizeMev()   — staged MEV ERC-20 → USDC → FeeVault accounting
//
// Uses LI.FI REST API (li.quest/v1/quote) — same routing engine as the user
// swap page, no 0x dependency needed. No integrator fee applied to self-swaps.
// =============================================================================

import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Hex,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { base } from 'viem/chains'
import {
  BASE_TOKENS,
  DUST_THRESHOLD_USD,
  type BaseToken,
} from './tokens'
import { LIFI_ROUTERS } from '@/lib/constants'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const LIFI_API    = 'https://li.quest/v1'
/** Native ETH / zero address — LI.FI uses this for native gas tokens */
const NATIVE_ETH  = '0x0000000000000000000000000000000000000000'
const BASE_CHAIN_ID = 8453

// ---------------------------------------------------------------------------
// OFFCHAIN-MONEY-08 (self-audit 2026-12): LI.FI quote responses are UNTRUSTED input.
// The treasury key only ever sends a swap to, and approves, LI.FI's official Diamond
// for the chain — the primary Diamond already listed in LIFI_ROUTERS (lib/constants.ts).
// A chain with no pinned Diamond is refused outright.
// ---------------------------------------------------------------------------
const LIFI_PRIMARY_DIAMOND = '0x1231deb6f5749ef6ce6943a275a1d3e7486f4eae'
export const LIFI_DIAMOND_BY_CHAIN: Readonly<Record<number, string>> = {
  [BASE_CHAIN_ID]: LIFI_PRIMARY_DIAMOND,
}
if (!LIFI_ROUTERS.has(LIFI_PRIMARY_DIAMOND)) {
  throw new Error('[sweep] pinned LI.FI Diamond missing from LIFI_ROUTERS')
}

/** Slippage requested from LI.FI (fraction). */
const LIFI_REQUEST_SLIPPAGE = 0.005
/** Default max accepted gap between the quote's toAmount and its toAmountMin. */
const DEFAULT_MAX_SLIPPAGE_BPS = 100
/** Default gas-price ceiling (wei) — Base typically runs far below 0.1 gwei. */
const DEFAULT_MAX_GAS_PRICE_WEI = 1_000_000_000n // 1 gwei

function envBigInt(name: string, fallback: bigint): bigint {
  const raw = process.env[name]
  if (!raw) return fallback
  if (!/^\d+$/.test(raw.trim())) throw new Error(`${name} must be a non-negative integer`)
  return BigInt(raw.trim())
}

export interface TreasurySwapLimits {
  maxSlippageBps: bigint
  maxGasPriceWei: bigint
}

export function treasurySwapLimits(): TreasurySwapLimits {
  const maxSlippageBps = envBigInt('TREASURY_SWAP_MAX_SLIPPAGE_BPS', BigInt(DEFAULT_MAX_SLIPPAGE_BPS))
  if (maxSlippageBps > 10_000n) throw new Error('TREASURY_SWAP_MAX_SLIPPAGE_BPS must be <= 10000')
  return {
    maxSlippageBps,
    maxGasPriceWei: envBigInt('TREASURY_SWAP_MAX_GAS_PRICE_WEI', DEFAULT_MAX_GAS_PRICE_WEI),
  }
}
// ---------------------------------------------------------------------------
// Minimal ABIs
// ---------------------------------------------------------------------------
const ERC20_ABI = parseAbi([
  'function balanceOf(address owner) view returns (uint256)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
])

const FEE_VAULT_ABI = parseAbi([
  'function receiveFees(uint256 amount, string source) external',
])

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------
export interface SweepTokenResult {
  symbol:      string
  address:     string
  balanceRaw:  string   // raw bigint as decimal string
  balanceUsd:  number
  status:      'zero_balance' | 'skipped_dust' | 'no_route' | 'approved' | 'swapped' | 'error'
  txHash?:     string
  error?:      string
}

export interface SweepReport {
  treasury:       string
  sweepedAt:      string
  tokensChecked:  number
  tokensSwapped:  number
  results:        SweepTokenResult[]
}

export interface NormalizeMevTokenResult extends SweepTokenResult {
  usdcReceivedRaw?: string
  feeVaultTxHash?: string
}

export interface NormalizeMevReport {
  treasury:            string
  feeVault:            string
  normalizedAt:        string
  tokensChecked:       number
  tokensNormalized:    number
  totalUsdcDeposited:  string
  results:             NormalizeMevTokenResult[]
}

// ---------------------------------------------------------------------------
// LI.FI quote response (simplified — only fields we use)
// ---------------------------------------------------------------------------
export interface LifiQuote {
  action?: {
    fromChainId?: number
    toChainId?:   number
    fromToken?:   { address?: string }
    toToken?:     { address?: string }
    fromAmount?:  string
    fromAddress?: string
    toAddress?:   string
  }
  estimate?: {
    approvalAddress?: string
    toAmount?:        string
    toAmountMin?:     string
  }
  transactionRequest?: {
    to:        string
    from?:     string
    data:      string
    value?:    string
    chainId?:  number
    gasPrice?: string
    gasLimit?: string
  }
}

export interface ValidatedLifiSwap {
  to:              Address
  data:            Hex
  /** Pinned Diamond, or null when the quote needs no approval (native source). */
  spender:         Address | null
  toAmountMin:     bigint
}

const eqAddr = (a: string | undefined, b: string) =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase()

/**
 * Validate an untrusted LI.FI quote against exactly what was requested (OFFCHAIN-MONEY-08).
 * Throws on any mismatch; the caller must not send anything for a rejected quote.
 */
export function validateLifiQuote(
  quote: LifiQuote,
  expected: {
    chainId:   number
    fromToken: string
    toToken:   string
    amount:    bigint
    treasury:  string
  },
  limits: Pick<TreasurySwapLimits, 'maxSlippageBps'>
): ValidatedLifiSwap {
  const diamond = LIFI_DIAMOND_BY_CHAIN[expected.chainId]
  if (!diamond) throw new Error(`no pinned LI.FI Diamond for chain ${expected.chainId}`)

  const tx = quote.transactionRequest
  if (!tx) throw new Error('quote has no transactionRequest')
  if (!eqAddr(tx.to, diamond)) throw new Error(`quote tx.to ${tx.to} is not the pinned LI.FI Diamond`)
  if (tx.chainId !== undefined && Number(tx.chainId) !== expected.chainId) throw new Error('quote tx chainId mismatch')
  if (tx.from !== undefined && !eqAddr(tx.from, expected.treasury)) throw new Error('quote tx.from is not the treasury')
  if (typeof tx.data !== 'string' || !/^0x[0-9a-fA-F]*$/.test(tx.data) || tx.data.length < 10) {
    throw new Error('quote tx.data is malformed')
  }
  // ERC-20 source: the swap must not move native ETH out of the treasury.
  if (BigInt(tx.value ?? '0') !== 0n) throw new Error('quote tx.value must be 0 for an ERC-20 source')

  const a = quote.action
  if (!a) throw new Error('quote has no action')
  if (Number(a.fromChainId) !== expected.chainId || Number(a.toChainId) !== expected.chainId) {
    throw new Error('quote chain mismatch')
  }
  if (!eqAddr(a.fromToken?.address, expected.fromToken)) throw new Error('quote fromToken mismatch')
  if (!eqAddr(a.toToken?.address, expected.toToken)) throw new Error('quote toToken mismatch')
  if (a.fromAmount !== expected.amount.toString()) throw new Error('quote fromAmount mismatch')
  if (!eqAddr(a.toAddress, expected.treasury)) throw new Error('quote toAddress is not the treasury')
  if (a.fromAddress !== undefined && !eqAddr(a.fromAddress, expected.treasury)) {
    throw new Error('quote fromAddress is not the treasury')
  }

  const est = quote.estimate
  if (!est?.toAmount || !est.toAmountMin) throw new Error('quote has no toAmount/toAmountMin')
  if (!/^\d+$/.test(est.toAmount) || !/^\d+$/.test(est.toAmountMin)) throw new Error('quote amounts malformed')
  const toAmount = BigInt(est.toAmount)
  const toAmountMin = BigInt(est.toAmountMin)
  if (toAmountMin === 0n || toAmountMin > toAmount) throw new Error('quote toAmountMin out of range')
  if (toAmountMin * 10_000n < toAmount * (10_000n - limits.maxSlippageBps)) {
    throw new Error('quote minimum-out exceeds the slippage bound')
  }

  let spender: Address | null = null
  if (est.approvalAddress !== undefined) {
    if (!eqAddr(est.approvalAddress, diamond)) {
      throw new Error(`quote approval spender ${est.approvalAddress} is not the pinned LI.FI Diamond`)
    }
    spender = diamond as Address
  }

  return { to: diamond as Address, data: tx.data as Hex, spender, toAmountMin }
}

/** Wait for a receipt and require status === 'success'. */
export async function waitForSuccess(publicClient: any, hash: Hex, label: string): Promise<void> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash })
  if (receipt?.status !== 'success') throw new Error(`${label} tx ${hash} did not succeed (${receipt?.status})`)
}

/** Read the node's gas price and refuse to transact above the configured ceiling. */
export async function cappedGasPrice(publicClient: any, maxGasPriceWei: bigint): Promise<bigint> {
  const gasPrice: bigint = await publicClient.getGasPrice()
  if (gasPrice > maxGasPriceWei) {
    throw new Error(`gas price ${gasPrice} wei exceeds ceiling ${maxGasPriceWei} wei`)
  }
  return gasPrice
}

/**
 * Approve the pinned spender (if needed) and send a validated LI.FI swap. Gas price comes
 * from our own RPC (capped) — never from the quote — and gas is estimated by our node.
 * Every receipt must succeed.
 */
async function executeValidatedSwap(
  publicClient: any,
  walletClient: any,
  treasury: Address,
  token: BaseToken,
  amount: bigint,
  swap: ValidatedLifiSwap,
  limits: TreasurySwapLimits
): Promise<Hex> {
  if (swap.spender) {
    await ensureAllowance(publicClient, walletClient, treasury, token.address as Address, swap.spender, amount, limits)
  }
  const gasPrice = await cappedGasPrice(publicClient, limits.maxGasPriceWei)
  const txHash: Hex = await walletClient.sendTransaction({
    chain:    base,
    to:       swap.to,
    data:     swap.data,
    value:    0n,
    gasPrice,
  })
  await waitForSuccess(publicClient, txHash, 'swap')
  return txHash
}

// ---------------------------------------------------------------------------
// Fetch a same-chain LI.FI quote: token → native ETH on Base
// ---------------------------------------------------------------------------
async function getLifiQuote(
  token:     BaseToken,
  amount:    bigint,
  wallet:    string,
  toToken:   string
): Promise<LifiQuote | null> {
  // Server-only. The NEXT_PUBLIC_ fallback was removed: setting it would inline the key into
  // the client bundle (the exact footgun the LIFI_API_KEY rename was meant to close).
  const apiKey = process.env.LIFI_API_KEY
  const params = new URLSearchParams({
    fromChain:       '8453',
    toChain:         '8453',
    fromToken:       token.address,
    toToken,
    fromAmount:      amount.toString(),
    fromAddress:     wallet,
    toAddress:       wallet,
    slippage:        String(LIFI_REQUEST_SLIPPAGE),
    skipSimulation:  'true',
    allowExchanges:  'baseswap,aerodrome,uniswapv3,pancakeswapv3',
  })

  const res = await fetch(`${LIFI_API}/quote?${params}`, {
    headers: {
      'x-lifi-api-key': apiKey ?? '',
      'Content-Type':   'application/json',
    },
  })

  if (!res.ok) {
    const body = await res.text()
    throw new Error(`LI.FI quote ${res.status}: ${body.slice(0, 200)}`)
  }

  return res.json() as Promise<LifiQuote>
}

// ---------------------------------------------------------------------------
// Rough USD value estimate for dust filtering
// Uses LI.FI quote with a small sentinel amount to get the exchange rate,
// then scales to the actual balance. Falls back to 0 on error.
// ---------------------------------------------------------------------------
async function estimateUsd(token: BaseToken, amount: bigint, treasury: string): Promise<number> {
  try {
    // Use 1 unit of the token (adjusted for decimals) as the sentinel
    const sentinelAmount = BigInt(10 ** token.decimals)  // 1 full token
    const quote = await getLifiQuote(token, sentinelAmount, treasury, NATIVE_ETH)
    if (!quote?.estimate?.toAmountMin) return 0

    // toAmountMin is ETH wei for 1 full token
    const ethPerToken  = Number(BigInt(quote.estimate.toAmountMin)) / 1e18
    const tokenUnits   = Number(amount) / 10 ** token.decimals
    const ETH_USD_EST  = 3500  // rough — only used for dust threshold, not accounting
    return tokenUnits * ethPerToken * ETH_USD_EST
  } catch {
    return 0
  }
}

// ---------------------------------------------------------------------------
// Main sweep
// ---------------------------------------------------------------------------
export async function runSweep(): Promise<SweepReport> {
  const privateKey = process.env.TREASURY_PRIVATE_KEY
  if (!privateKey) throw new Error('TREASURY_PRIVATE_KEY not set in env')

  const account  = privateKeyToAccount(`0x${privateKey}` as Hex)
  const treasury = account.address as Address

  const publicClient = createPublicClient({
    chain:     base,
    transport: http(process.env.BASE_RPC_URL ?? 'https://mainnet.base.org'),
  })

  const walletClient = createWalletClient({
    account,
    chain:     base,
    transport: http(process.env.BASE_RPC_URL ?? 'https://mainnet.base.org'),
  })

  const limits = treasurySwapLimits()
  const results:      SweepTokenResult[] = []
  let   tokensSwapped = 0

  for (const token of BASE_TOKENS) {
    const result: SweepTokenResult = {
      symbol:     token.symbol,
      address:    token.address,
      balanceRaw: '0',
      balanceUsd: 0,
      status:     'zero_balance',
    }

    try {
      // ── 1. Read balance ────────────────────────────────────────────────
      const balance = await publicClient.readContract({
        address:      token.address as Address,
        abi:          ERC20_ABI,
        functionName: 'balanceOf',
        args:         [treasury],
      })
      result.balanceRaw = balance.toString()

      if (balance === 0n) {
        results.push(result)
        continue
      }

      // ── 2. Dust check ──────────────────────────────────────────────────
      const usdValue = await estimateUsd(token, balance, treasury)
      result.balanceUsd = usdValue

      if (usdValue < DUST_THRESHOLD_USD) {
        result.status = 'skipped_dust'
        results.push(result)
        continue
      }

      // ── 3. LI.FI quote ────────────────────────────────────────────────
      let quote: LifiQuote | null = null
      try {
        quote = await getLifiQuote(token, balance, treasury, NATIVE_ETH)
      } catch (err) {
        result.status = 'no_route'
        result.error  = (err as Error).message
        results.push(result)
        continue
      }

      if (!quote?.transactionRequest) {
        result.status = 'no_route'
        results.push(result)
        continue
      }

      // ── 4. Validate the untrusted quote, then approve (pinned spender) + swap ──
      const swap = validateLifiQuote(
        quote,
        { chainId: BASE_CHAIN_ID, fromToken: token.address, toToken: NATIVE_ETH, amount: balance, treasury },
        limits
      )
      const txHash = await executeValidatedSwap(publicClient, walletClient, treasury, token, balance, swap, limits)

      result.status  = 'swapped'
      result.txHash  = txHash
      tokensSwapped++
      console.log(
        `[sweep] ✓ ${token.symbol} → ETH | $${usdValue.toFixed(2)} | tx ${txHash}`
      )

    } catch (err) {
      result.status = 'error'
      result.error  = (err as Error).message
      console.error(`[sweep] ✗ ${token.symbol}:`, (err as Error).message)
    }

    results.push(result)
  }

  return {
    treasury:      treasury,
    sweepedAt:     new Date().toISOString(),
    tokensChecked: BASE_TOKENS.length,
    tokensSwapped,
    results,
  }
}

function getFeeVaultAddress(): Address {
  const feeVault = (process.env.FEE_VAULT_ADDRESS ?? process.env.NEXT_PUBLIC_FEE_VAULT_ADDRESS ?? '') as Address
  if (!/^0x[a-fA-F0-9]{40}$/.test(feeVault)) {
    throw new Error('FEE_VAULT_ADDRESS or NEXT_PUBLIC_FEE_VAULT_ADDRESS must be set to a valid address')
  }
  return feeVault
}

async function ensureAllowance(
  publicClient: any,
  walletClient: any,
  owner: Address,
  tokenAddress: Address,
  spender: Address,
  amount: bigint,
  limits: TreasurySwapLimits
) {
  const allowed = await publicClient.readContract({
    address: tokenAddress,
    abi: ERC20_ABI,
    functionName: 'allowance',
    args: [owner, spender],
  })

  if (allowed >= amount) return

  const approve = async (value: bigint): Promise<Hex> =>
    walletClient.writeContract({
      chain: base,
      address: tokenAddress,
      abi: ERC20_ABI,
      functionName: 'approve',
      args: [spender, value],
      gasPrice: await cappedGasPrice(publicClient, limits.maxGasPriceWei),
    })

  let approveTx: Hex
  try {
    approveTx = await approve(amount)
  } catch (approveErr) {
    if (allowed > 0n) {
      // Tokens like USDT require resetting a non-zero allowance first.
      const resetTx = await approve(0n)
      await waitForSuccess(publicClient, resetTx, 'approve-reset')
      approveTx = await approve(amount)
    } else {
      throw approveErr
    }
  }

  await waitForSuccess(publicClient, approveTx, 'approve')
}

export async function runNormalizeMev(): Promise<NormalizeMevReport> {
  const privateKey = process.env.MEV_TREASURY_PRIVATE_KEY ?? process.env.TREASURY_PRIVATE_KEY
  if (!privateKey) throw new Error('MEV_TREASURY_PRIVATE_KEY or TREASURY_PRIVATE_KEY not set in env')

  const feeVault = getFeeVaultAddress()
  const account = privateKeyToAccount(`0x${privateKey}` as Hex)
  const treasury = account.address as Address

  const publicClient = createPublicClient({
    chain: base,
    transport: http(process.env.BASE_RPC_URL ?? 'https://mainnet.base.org'),
  })

  const walletClient = createWalletClient({
    account,
    chain: base,
    transport: http(process.env.BASE_RPC_URL ?? 'https://mainnet.base.org'),
  })

  const usdcToken = BASE_TOKENS.find((token) => token.symbol === 'USDC')
  if (!usdcToken) throw new Error('USDC token config missing from BASE_TOKENS')

  const limits = treasurySwapLimits()
  const results: NormalizeMevTokenResult[] = []
  let tokensNormalized = 0
  let totalUsdcDeposited = 0n

  for (const token of BASE_TOKENS) {
    const result: NormalizeMevTokenResult = {
      symbol: token.symbol,
      address: token.address,
      balanceRaw: '0',
      balanceUsd: 0,
      status: 'zero_balance',
    }

    try {
      const balance = await publicClient.readContract({
        address: token.address as Address,
        abi: ERC20_ABI,
        functionName: 'balanceOf',
        args: [treasury],
      })
      result.balanceRaw = balance.toString()

      if (balance === 0n) {
        results.push(result)
        continue
      }

      const usdValue = await estimateUsd(token, balance, treasury)
      result.balanceUsd = usdValue

      if (usdValue < DUST_THRESHOLD_USD) {
        result.status = 'skipped_dust'
        results.push(result)
        continue
      }

      let usdcReceived = 0n

      if (token.symbol === 'USDC') {
        usdcReceived = balance
      } else {
        const usdcBefore = await publicClient.readContract({
          address: usdcToken.address as Address,
          abi: ERC20_ABI,
          functionName: 'balanceOf',
          args: [treasury],
        })

        let quote: LifiQuote | null = null
        try {
          quote = await getLifiQuote(token, balance, treasury, usdcToken.address)
        } catch (err) {
          result.status = 'no_route'
          result.error = (err as Error).message
          results.push(result)
          continue
        }

        if (!quote?.transactionRequest) {
          result.status = 'no_route'
          results.push(result)
          continue
        }

        // OFFCHAIN-MONEY-08: pin target/spender, check tokens/recipient/min-out, cap gas,
        // and require every receipt to succeed before anything is recorded.
        const swap = validateLifiQuote(
          quote,
          { chainId: BASE_CHAIN_ID, fromToken: token.address, toToken: usdcToken.address, amount: balance, treasury },
          limits
        )
        const swapTxHash = await executeValidatedSwap(publicClient, walletClient, treasury, token, balance, swap, limits)
        result.txHash = swapTxHash

        const usdcAfter = await publicClient.readContract({
          address: usdcToken.address as Address,
          abi: ERC20_ABI,
          functionName: 'balanceOf',
          args: [treasury],
        })

        usdcReceived = usdcAfter - usdcBefore
        if (usdcReceived < swap.toAmountMin) {
          // The swap delivered less than the quote's own minimum-out: do not book it.
          result.status = 'error'
          result.error = `swap delivered ${usdcReceived} USDC units, below quoted minimum ${swap.toAmountMin}`
          results.push(result)
          continue
        }
      }

      if (usdcReceived === 0n) {
        result.status = 'error'
        result.error = 'Normalization produced zero USDC'
        results.push(result)
        continue
      }

      await ensureAllowance(
        publicClient,
        walletClient,
        treasury,
        usdcToken.address as Address,
        feeVault,
        usdcReceived,
        limits
      )

      const feeVaultTxHash = await walletClient.writeContract({
        chain: base,
        address: feeVault,
        abi: FEE_VAULT_ABI,
        functionName: 'receiveFees',
        args: [usdcReceived, 'mev-normalized'],
        gasPrice: await cappedGasPrice(publicClient, limits.maxGasPriceWei),
      })
      await waitForSuccess(publicClient, feeVaultTxHash, 'receiveFees')

      result.status = 'swapped'
      result.usdcReceivedRaw = usdcReceived.toString()
      result.feeVaultTxHash = feeVaultTxHash
      totalUsdcDeposited += usdcReceived
      tokensNormalized++
    } catch (err) {
      result.status = 'error'
      result.error = (err as Error).message
    }

    results.push(result)
  }

  return {
    treasury,
    feeVault,
    normalizedAt: new Date().toISOString(),
    tokensChecked: BASE_TOKENS.length,
    tokensNormalized,
    totalUsdcDeposited: totalUsdcDeposited.toString(),
    results,
  }
}
