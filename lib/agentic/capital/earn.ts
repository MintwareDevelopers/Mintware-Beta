import { readEarnFee, earnFeeAbi } from '../cardops/fees'
import { erc20Abi, parseAbi, zeroAddress, type Address, type PublicClient } from 'viem'
import { readCardFundingGateway } from '@/lib/org/cardFundingReader'
import { abi as cardAbi, type Snapshot as CardSnapshot } from '../cardops/state'
import { assertLocalForkRpc } from '../chains'
import { blankPosition, pin } from './read'
import type { Position } from './types'

/** The supervisor registry currently has no live card/Earn admission. This reader is
 * available for a future reviewed binding; caller must supply its source evidence. */
export async function readEarnAndCard(
  client: PublicClient,
  rpcUrl: string,
  vault: Address,
  wallet: Address,
  source: 'none' | 'unverified_adapter' = 'unverified_adapter',
) {
  const chainId = await client.getChainId()
  if (chainId !== 84532 && chainId !== 31337) throw Error('testnet_required')
  if (chainId === 31337) assertLocalForkRpc(rpcUrl)
  const block = await client.getBlock()
  const pinned = pin(client, block)
  const gateway = await readCardFundingGateway(pinned, vault)
  const abi = [...cardAbi, ...erc20Abi]
  const [asset, adapter, shares, buffer, paused] = await Promise.all([
    pinned.readContract({ address: vault, abi: cardAbi, functionName: 'asset' }),
    pinned.readContract({ address: vault, abi: cardAbi, functionName: 'adapter' }),
    pinned.readContract({
      address: vault,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [wallet],
    }),
    pinned.readContract({
      address: gateway,
      abi: cardAbi,
      functionName: 'bufferOf',
      args: [wallet],
    }),
    pinned.readContract({ address: vault, abi: cardAbi, functionName: 'paused' }),
  ])
  const value = await pinned.readContract({ address: vault, abi: earnFeeAbi, functionName: 'convertToAssets', args: [shares] })
  const [decimals, cash, liquid, balance] = await Promise.all([
    pinned.readContract({ address: asset, abi: erc20Abi, functionName: 'decimals' }),
    pinned.readContract({
      address: asset,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [vault],
    }),
    adapter === zeroAddress
      ? 0n
      : pinned.readContract({ address: adapter, abi, functionName: 'maxWithdrawable' }),
    buffer === zeroAddress
      ? 0n
      : pinned.readContract({
          address: asset,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [buffer],
        }),
  ])
  const earn: Position = {
    ...blankPosition(`earn:${vault}`, 84532, vault, String(block.number)),
    kind: 'earn',
    earnFee: await readEarnFee(client, vault, block.number!).catch(() => null),
    shares: String(shares),
    value: { token: asset, decimals, amount: String(value) },
    source,
    activity: paused ? 'paused' : 'no_source',
    liquidity: {
      cash: String(cash),
      adapterAvailable: String(liquid),
      adapterDependent: String(value > cash ? value - cash : 0n),
    },
  }
  if (shares > 0n) {
    try {
      const burned = await pinned.simulateContract({
        address: vault,
        abi: parseAbi([
          'function withdraw(uint256 assets,address receiver,address owner) returns (uint256 shares)',
        ]),
        functionName: 'withdraw',
        args: [value, wallet, wallet],
        account: wallet,
      })
      earn.exit = {
        status: 'simulated',
        burned: String(burned.result),
        amounts: [earn.value!],
        partial: false,
        reason: null,
      }
    } catch {
      earn.exit.reason = 'withdraw_call_failed'
    }
  } else earn.exit = { status: 'empty', burned: '0', amounts: [], partial: false, reason: null }
  const card: Position = {
    ...blankPosition(`card:${gateway}`, 84532, gateway, String(block.number)),
    kind: 'card',
    value: { token: asset, decimals, amount: String(balance) },
    activity: 'buffer',
  }
  if ((await client.getBlock({ blockNumber: block.number! })).hash !== block.hash)
    throw Error('snapshot_reorg')
  return [earn, card]
}
/** Recorded cardops evidence stays explicit; never mix DB balances into bufferOf balances. */
export function cardPositions(s: CardSnapshot): Position[] {
  const value = (amount: string) => ({ token: s.asset, decimals: 6, amount })
  const earn: Position = {
    ...blankPosition('earn-fixture', s.chainId, s.vault, s.block),
    kind: 'earn',
    earnFee: s.earnFee,
    shares: s.shares,
    value: value(s.earnAssets),
    activity: s.vaultPaused ? 'paused' : 'no_source',
    liquidity: {
      cash: s.vaultCash,
      adapterAvailable: s.adapterLiquid,
      adapterDependent: String(
        BigInt(s.earnAssets) > BigInt(s.vaultCash)
          ? BigInt(s.earnAssets) - BigInt(s.vaultCash)
          : 0n,
      ),
    },
  }
  const card: Position = {
    ...blankPosition('card-fixture', s.chainId, s.gateway, s.block),
    kind: 'card',
    value: value(s.balance),
    activity: 'buffer',
    target: s.currentTarget,
  }
  return [earn, card]
}
