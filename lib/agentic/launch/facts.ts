import { agentRpcTransport } from '../rpc'
import { createPublicClient, parseAbi, type Address } from 'viem'
import type { LaunchPackage } from './types'
import { agenticChains } from '../chains'
const abi = parseAbi(['function decimals() view returns (uint8)', 'function description() view returns (string)', 'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)'])
export type FeedFact = { address: string; code: boolean; description: string; decimals: number; roundId: string; answer: string; startedAt: number; updatedAt: number; answeredInRound: string }
export type LaunchFacts = { chainId: number; block: string; timestamp: number; tokens: { address: string; decimals: number; code: boolean }[]; poolManagerCode: boolean; feeds: FeedFact[]; permissions?: { checker: string; checkerCode: boolean; adapter?: string; factory?: string; property?: string; adapterVerified?: boolean }
  /** Openings: the issuer wallet a person recorded (never from a proposal) and its token balance. */
  opening?: { issuerWallet: string | null; teamBalance: string } }
/** Uses trusted chain RPC configuration; owned addresses come from a repository-bound package. Reads pin one block. */
export async function readLaunchFacts(chainId: number, packageInput?: LaunchPackage, trusted?: { issuerWallet?: string | null }): Promise<LaunchFacts> {
  if (packageInput && packageInput.chainId !== chainId) throw Error('package_chain_mismatch')
  if (packageInput?.engineKind === 'opening') return readOpeningFacts(packageInput, trusted?.issuerWallet ?? null)
  const chain = agenticChains[chainId]; const cfg = chain?.launch
  if (packageInput?.engineKind === 'owned_pool') return readOwnedFacts(packageInput)
  if (!cfg || !chain.sequencerUptimeFeed) throw Error('launch_chain_unsupported')
  const client = createPublicClient({ transport: agentRpcTransport(chain) })
  if (await client.getChainId() !== chainId) throw Error('rpc_chain_mismatch')
  // Small confirmation lag avoids inconsistent latest heads across public RPC replicas.
  const head = await client.getBlockNumber()
  const block = await client.getBlock({ blockNumber: head > 5n ? head-5n : head }); const blockNumber = block.number
  const code = async (address: Address) => { const result = await client.getCode({ address, blockNumber }); return !!result && result !== '0x' }
  const feeds = await Promise.all([cfg.paxgFeed,cfg.xauFeed,cfg.quoteFeed,chain.sequencerUptimeFeed].map(async address => {
    const [exists, decimals, description, round] = await Promise.all([code(address),client.readContract({ address,abi,functionName:'decimals',blockNumber }),client.readContract({ address,abi,functionName:'description',blockNumber }),client.readContract({ address,abi,functionName:'latestRoundData',blockNumber })])
    return { address: address.toLowerCase(), code: exists, decimals, description, roundId: String(round[0]), answer: String(round[1]), startedAt: Number(round[2]), updatedAt: Number(round[3]), answeredInRound: String(round[4]) }
  }))
  const tokens = await Promise.all([cfg.asset,cfg.quote].map(async address => ({ address, code: await code(address), decimals: await client.readContract({ address,abi,functionName:'decimals',blockNumber }) })))
  return { chainId,block:String(blockNumber),timestamp:Number(block.timestamp),tokens,feeds,poolManagerCode:await code(cfg.poolManager) }
}

/** Addresses are from a repository-bound package; reads grant no trust or admission. */
async function readOwnedFacts(p: Extract<LaunchPackage, {engineKind: 'owned_pool'}>): Promise<LaunchFacts> {
  const chain = agenticChains[p.chainId]; const cfg = chain?.ownedLaunch
  if (!cfg) throw Error('owned_launch_chain_unsupported')
  const client = createPublicClient({ transport: agentRpcTransport(chain) })
  if (await client.getChainId() !== p.chainId) throw Error('rpc_chain_mismatch')
  const head = await client.getBlockNumber(); const block = await client.getBlock({blockNumber: head > 5n ? head-5n : head})
  const code = async (address: Address) => { const value = await client.getCode({address, blockNumber: block.number}); return !!value && value !== '0x' }
  const tokens = await Promise.all([p.asset,p.quote].map(async token => ({address: token.address, code: await code(token.address as Address), decimals: await client.readContract({address: token.address as Address, abi, functionName:'decimals',blockNumber:block.number})})))
  const permissions: NonNullable<LaunchFacts['permissions']> = {checker:p.permissions.allowlistChecker,checkerCode:await code(p.permissions.allowlistChecker as Address)}
  // An address must first be admitted by trusted chain configuration, never by a proposal.
  if (p.permissions.factory !== 'create' && cfg.factories.includes(p.permissions.factory as Address) && p.permissions.adapter !== 'create') {
    const factory = p.permissions.factory as Address; const adapter = p.permissions.adapter as Address
    const bindingAbi = parseAbi(['function POOL_MANAGER() view returns(address)', 'function PERMISSIONED_TOKEN() view returns(address)', 'function allowListChecker() view returns(address)', 'function owner() view returns(address)', 'function verifiedPermissionsAdapterOf(address) view returns(address)'])
    const read = (address:Address, functionName:'POOL_MANAGER'|'PERMISSIONED_TOKEN'|'allowListChecker'|'owner') => client.readContract({address,abi:bindingAbi,functionName,blockNumber:block.number})
    const [factoryCode,adapterCode,factoryManager,adapterManager,property,checker,owner,verified] = await Promise.all([
      code(factory),code(adapter),read(factory,'POOL_MANAGER'),read(adapter,'POOL_MANAGER'),read(adapter,'PERMISSIONED_TOKEN'),read(adapter,'allowListChecker'),read(adapter,'owner'),
      client.readContract({address:factory,abi:bindingAbi,functionName:'verifiedPermissionsAdapterOf',args:[adapter],blockNumber:block.number}),
    ])
    Object.assign(permissions,{factory:factory.toLowerCase(),adapter:adapter.toLowerCase(),property:property.toLowerCase(),adapterVerified:factoryCode && adapterCode && factoryManager.toLowerCase()===cfg.poolManager && adapterManager.toLowerCase()===cfg.poolManager && property.toLowerCase()===p.asset.address && verified.toLowerCase()===p.asset.address && checker.toLowerCase()===p.permissions.allowlistChecker && !/^0x0{40}$/i.test(owner)})
  }
  return {chainId:p.chainId,block:String(block.number),timestamp:Number(block.timestamp),tokens,feeds:[],poolManagerCode:await code(cfg.poolManager), permissions}
}

/** The token and quote as deployed, and the recorded issuer wallet's balance. The wallet comes from the operator. */
async function readOpeningFacts(p: Extract<LaunchPackage, {engineKind: 'opening'}>, issuerWallet: string | null): Promise<LaunchFacts> {
  const chain = agenticChains[p.chainId]
  if (!chain?.openingLaunch) throw Error('opening_launch_chain_unsupported')
  const client = createPublicClient({ transport: agentRpcTransport(chain) })
  if (await client.getChainId() !== p.chainId) throw Error('rpc_chain_mismatch')
  const head = await client.getBlockNumber(); const block = await client.getBlock({blockNumber: head > 5n ? head-5n : head})
  const code = async (address: Address) => { const value = await client.getCode({address, blockNumber: block.number}); return !!value && value !== '0x' }
  const tokens = await Promise.all([p.asset,p.quote].map(async token => ({address: token.address, code: await code(token.address as Address), decimals: await client.readContract({address: token.address as Address, abi, functionName:'decimals',blockNumber:block.number})})))
  const balanceAbi = parseAbi(['function balanceOf(address) view returns (uint256)'])
  const teamBalance = issuerWallet ? String(await client.readContract({address: p.asset.address as Address, abi: balanceAbi, functionName: 'balanceOf', args: [issuerWallet as Address], blockNumber: block.number})) : '0'
  return {chainId:p.chainId,block:String(block.number),timestamp:Number(block.timestamp),tokens,feeds:[],poolManagerCode:await code(chain.openingLaunch.poolManager),opening:{issuerWallet,teamBalance}}
}
