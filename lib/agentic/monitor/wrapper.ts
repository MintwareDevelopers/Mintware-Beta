import { parseAbi, erc20Abi, encodeAbiParameters, decodeAbiParameters, type Address, type Hex, type PublicClient } from 'viem'
export const wrapperAbi = parseAbi([
  'function verifiedSelector() view returns (bytes4)', 'function rebaseSelector() view returns (bytes4)',
  'function underlying() view returns (address)', 'function issuer() view returns (address)',
  'function totalSupply() view returns (uint256)', 'function approved(address) view returns (bool)',
  'function freezeEnabled() view returns (bool)', 'function frozen(address) view returns (bool)',
  'function pauseSelector() view returns (bytes4)', 'function freezeSelector() view returns (bytes4)',
  'function pendingIssuer() view returns (address)', 'function pendingIssuerEta() view returns (uint256)',
  'event AdditionProposed(address indexed account,uint256 eta,uint256 epoch)',
  'event ApprovalSet(address indexed account,bool approved)',
  'event IssuerProposed(address indexed issuer,uint256 eta)',
  'event IssuerChanged(address indexed issuer,uint256 epoch)',
  'event FreezeSet(address indexed account,bool frozen)',
])
export type WrapperWatch = { wrapper: Address; underlying: Address; fromBlock: string; accounts: Address[]; assetId?: string }
export type WrapperState = {
  wrapper: Address; underlying: Address; issuer: Address; supply: string; backing: string; surplus: string;
  backingRatioBps: string; underlyingAllowlisted: boolean | null; rebaseDetected: boolean; rebaseWindowStart: string;
  paused: boolean; underlyingFrozen: boolean; freezeEnabled: boolean;
  accounts: { address: Address; approved: boolean; frozen: boolean; underlyingFrozen: boolean }[];
  pendingIssuer: Address; pendingIssuerEta: string; listChanges: number; freezeChanges: number;
  fromBlock: string; throughBlock: string;
}
/** All calls and event windows pin one block. Unknown controls/log history throw, never resolve alerts. */
export async function readWrapperState(client: PublicClient, watch: WrapperWatch, block: bigint): Promise<WrapperState> {
  const from = BigInt(watch.fromBlock)
  if (from < 0n || from > block) throw Error('invalid_wrapper_log_window')
  const common = { address: watch.wrapper, abi: wrapperAbi, blockNumber: block }
  const [underlying, issuer, supply, pauseSelector, freezeSelector, freezeEnabled, pendingIssuer, eta, verifiedSelector, rebaseSelector] = await Promise.all([
    client.readContract({ ...common, functionName: 'underlying' }), client.readContract({ ...common, functionName: 'issuer' }),
    client.readContract({ ...common, functionName: 'totalSupply' }), client.readContract({ ...common, functionName: 'pauseSelector' }),
    client.readContract({ ...common, functionName: 'freezeSelector' }), client.readContract({ ...common, functionName: 'freezeEnabled' }),
    client.readContract({ ...common, functionName: 'pendingIssuer' }), client.readContract({ ...common, functionName: 'pendingIssuerEta' }),
    client.readContract({...common, functionName:'verifiedSelector'}), client.readContract({...common, functionName:'rebaseSelector'}),
  ])
  if (underlying.toLowerCase() !== watch.underlying.toLowerCase()) throw Error('wrapper_underlying_mismatch')
  const control = async (selector: Hex, account?: Address) => {
    if (selector === '0x00000000') return false // Explicit immutable absence, disclosed by reviewed package.
    const data = `${selector}${account ? encodeAbiParameters([{type:'address'}], [account]).slice(2) : ''}` as Hex
    const result = await client.call({ to: underlying, data, blockNumber: block })
    if (!result.data || result.data.length !== 66) throw Error('wrapper_control_unavailable')
    const [value] = decodeAbiParameters([{type:'uint256'}], result.data)
    if (value > 1n) throw Error('wrapper_control_unavailable')
    return value === 1n
  }
  const [backing, paused, underlyingFrozen, accounts] = await Promise.all([
    client.readContract({address:underlying, abi:erc20Abi, functionName:'balanceOf', args:[watch.wrapper], blockNumber:block}),
    control(pauseSelector), control(freezeSelector, watch.wrapper),
    Promise.all(watch.accounts.map(async address => ({ address,
      approved: await client.readContract({...common, functionName:'approved', args:[address]}),
      frozen: await client.readContract({...common, functionName:'frozen', args:[address]}),
      underlyingFrozen: await control(freezeSelector, address),
    }))),
  ])
  const underlyingAllowlisted = verifiedSelector === '0x00000000' ? null : await control(verifiedSelector, watch.wrapper)
  const declaredRebasing = await control(rebaseSelector)
  // Compare balance movement with Transfer events: detects silent rebases/multipliers,
  // including positive rebases. This is an anomaly signal, not proof of token semantics.
  const initialBacking = await client.readContract({address:underlying, abi:erc20Abi, functionName:'balanceOf', args:[watch.wrapper], blockNumber:from > 0n ? from - 1n : 0n})
  let netTransfers = 0n
  for (let start = from > 0n ? from : 1n; start <= block; start += 5000n) {
    const range = {address:underlying, abi:erc20Abi, eventName:'Transfer' as const, fromBlock:start, toBlock:start+4999n < block ? start+4999n : block, strict:true as const}
    const [incoming, outgoing] = await Promise.all([
      client.getContractEvents({...range, args:{to:watch.wrapper}}),
      client.getContractEvents({...range, args:{from:watch.wrapper}}),
    ])
    for (const log of incoming) if (log.eventName === 'Transfer') netTransfers += log.args.value
    for (const log of outgoing) if (log.eventName === 'Transfer') netTransfers -= log.args.value
  }
  const rebaseDetected = declaredRebasing || backing !== initialBacking + netTransfers
  let listChanges = 0, freezeChanges = 0
  for (let start = from; start <= block; start += 5000n) {
    const logs = await client.getContractEvents({address:watch.wrapper, abi:wrapperAbi, fromBlock:start, toBlock:start+4999n < block ? start+4999n : block, strict:true})
    listChanges += logs.filter(l => l.eventName !== 'FreezeSet').length
    freezeChanges += logs.filter(l => l.eventName === 'FreezeSet').length
  }
  return {backingRatioBps:String(supply === 0n ? 10000n : backing*10000n/supply), underlyingAllowlisted, rebaseDetected, rebaseWindowStart:String(from > 0n ? from - 1n : 0n), wrapper:watch.wrapper, underlying, issuer, supply:String(supply), backing:String(backing), surplus:String(backing > supply ? backing-supply : 0n), paused, underlyingFrozen, freezeEnabled, accounts, pendingIssuer, pendingIssuerEta:String(eta), listChanges, freezeChanges, fromBlock:String(from), throughBlock:String(block)}
}
export function wrapperChanges(s: WrapperState): string[] {
  return [
    ...(BigInt(s.backing) < BigInt(s.supply) ? ['wrapper_backing_deficit'] : []),
    ...(s.underlyingAllowlisted === false ? ['wrapper_custody_delisted'] : []),
    ...(s.rebaseDetected ? ['underlying_rebase_detected'] : []),
    ...(s.paused ? ['underlying_paused'] : []),
    ...(s.underlyingFrozen || s.accounts.some(a => a.underlyingFrozen) ? ['underlying_frozen'] : []),
    ...(s.accounts.some(a => !a.approved) ? ['wrapper_operator_not_approved'] : []),
    ...(s.accounts.some(a => a.frozen) || s.freezeChanges ? ['wrapper_freeze_changed'] : []),
    ...(s.listChanges ? ['wrapper_issuer_list_changed'] : []),
  ]
}
