import { encodeFunctionData, type Address, type PublicClient } from 'viem'
import { redemptionAbi, type RedemptionWatch } from '../redemption/read'
import { redemptionTerms } from '../redemption/terms'
import { digest } from '../launch/artifact'
import type { UnsignedTransaction } from './prepare'

/** Wrapper exits are distinct from MarketEngine LP withdrawals. No signing or sending. */
export async function prepareWrapperExit(client: PublicClient, input: {
  chainId: number; watch: RedemptionWatch; wallet: Address; receiver: Address
  action: 'request' | 'claim' | 'redeem'; shares: string; block: bigint
}) {
  if (![31337,84532].includes(input.chainId) || !['request','claim','redeem'].includes(input.action)) throw Error('invalid_redemption_input')
  const terms = redemptionTerms(input.watch.redemption,input.watch.sources)
  if (!/^[1-9][0-9]*$/.test(input.shares) || !/^0x[0-9a-fA-F]{40}$/.test(input.wallet) || !/^0x[0-9a-fA-F]{40}$/.test(input.receiver)) throw Error('invalid_redemption_input')
  if (await client.getChainId() !== input.chainId) throw Error('redemption_chain_mismatch')
  const head = await client.getBlock({blockNumber:input.block})
  const common = {address:input.watch.wrapper,abi:redemptionAbi,blockNumber:input.block}
  const mode = await client.readContract({...common,functionName:'redemptionMode'})
  const underlying = await client.readContract({...common,functionName:'underlying'})
  if (mode !== terms.mode || underlying.toLowerCase() !== input.watch.underlying.toLowerCase()) throw Error('redemption_binding_mismatch')
  if ((mode === 1 && input.action === 'redeem') || (mode === 0 && input.action !== 'redeem')) throw Error('redemption_action_mismatch')
  const functionName = input.action === 'request' ? 'requestRedeem' : 'redeem'
  if (input.action === 'claim' && await client.readContract({...common,functionName:'claimableRedeemRequest',args:[0n,input.wallet]}) < BigInt(input.shares)) throw Error('redemption_not_claimable')
  const args = [BigInt(input.shares),input.action === 'request' ? input.wallet : input.receiver,input.wallet] as const
  await client.simulateContract({...common,functionName,args,account:input.wallet})
  if (!head.hash || (await client.getBlock({blockNumber:input.block})).hash !== head.hash) throw Error('redemption_reorg')
  const transaction: UnsignedTransaction = {chainId:input.chainId,to:input.watch.wrapper,data:encodeFunctionData({abi:redemptionAbi,functionName,args}),value:'0',decode:{function:functionName,args:args.map(String)}}
  const plan = {transaction,block:String(input.block),blockHash:head.hash,wallet:input.wallet,terms,
    explanation:mode === 1 ? `Request locks shares; wait for issuer fulfilment, then claim using redeem. Stated notice: ${terms.noticeSeconds} seconds; settlement timing and receiver eligibility remain issuer-dependent.` : 'Synchronous redemption remains subject to receiver eligibility and backing.',
    expiresAt:Number(head.timestamp)+300}
  return {plan,digest:digest(plan)}
}
