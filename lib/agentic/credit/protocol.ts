import { parseAbi, encodeAbiParameters, keccak256, type PublicClient } from 'viem'
export const MORPHO = '0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb' as const
export const IRM = '0x46415998764C29aB2a25CbeA6254146D50D22687' as const
export const FACTORY = '0x2DC205F24BCb6B311E5cdf0745B0741648Aebd3d' as const
export const WAD = 10n ** 18n, SCALE = 10n ** 36n
export const paramsTuple = '(address loanToken,address collateralToken,address oracle,address irm,uint256 lltv)'
export const marketTuple = '(uint128 totalSupplyAssets,uint128 totalSupplyShares,uint128 totalBorrowAssets,uint128 totalBorrowShares,uint128 lastUpdate,uint128 fee)'
export const abi = parseAbi([
  `function idToMarketParams(bytes32) view returns (${paramsTuple})`,
  `function market(bytes32) view returns ${marketTuple}`,
  'function position(bytes32,address) view returns (uint256 supplyShares,uint128 borrowShares,uint128 collateral)',
  'function isIrmEnabled(address) view returns (bool)', 'function isLltvEnabled(uint256) view returns (bool)',
  `function createMarket(${paramsTuple})`,
  `function supply(${paramsTuple},uint256,uint256,address,bytes) returns (uint256,uint256)`,
  `function supplyCollateral(${paramsTuple},uint256,address,bytes)`,
  `function borrow(${paramsTuple},uint256,uint256,address,address) returns (uint256,uint256)`,
  `function repay(${paramsTuple},uint256,uint256,address,bytes) returns (uint256,uint256)`,
  `function liquidate(${paramsTuple},address,uint256,uint256,bytes) returns (uint256,uint256)`,
  `function accrueInterest(${paramsTuple})`,
])
export const oracleAbi = parseAbi(['function price() view returns (uint256)',
  'function BASE_VAULT() view returns (address)', 'function QUOTE_VAULT() view returns (address)',
  'function BASE_FEED_1() view returns (address)', 'function BASE_FEED_2() view returns (address)',
  'function QUOTE_FEED_1() view returns (address)', 'function QUOTE_FEED_2() view returns (address)'])
export const factoryAbi = parseAbi([
  'function createMorphoChainlinkOracleV2(address,uint256,address,address,uint256,address,uint256,address,address,uint256,bytes32) returns (address)',
  'function isMorphoChainlinkOracleV2(address) view returns (bool)',
])
export type MarketParams = { loanToken:`0x${string}`; collateralToken:`0x${string}`; oracle:`0x${string}`; irm:`0x${string}`; lltv:bigint }
export const marketId = (p:MarketParams) => keccak256(encodeAbiParameters(
  [{type:'address'},{type:'address'},{type:'address'},{type:'address'},{type:'uint256'}], [p.loanToken,p.collateralToken,p.oracle,p.irm,p.lltv]))
export const ceil = (a:bigint,b:bigint) => (a+b-1n)/b
export function accruedDebt(shares:bigint, assets:bigint, totalShares:bigint, rate:bigint, elapsed:bigint) {
  const first = rate * elapsed, second = first * first / (2n*WAD), third = second * first / (3n*WAD)
  const accrued = assets + assets * (first + second + third) / WAD
  return ceil(shares * (accrued + 1n), totalShares + 1000000n)
}
/** Refuse substituted deployments before using them. Hashes observed on both networks in evidence JSON. */
export async function verifyProtocol(client:PublicClient, chainId:84532|8453, blockNumber:bigint) {
  const hashes = [chainId === 84532 ? '0xde5df0406e830f48506c94032a90a393b444b3de1cd5340d8c1a131a41189d3d' : '0xaa76348c0b91e5dfcece228ef6847b0c5081656d2def05c5617bcab659f0b819',
    '0x9978b522abfe0f3b8279800375d833b9d9660ae4f6321a2efb1f1f98850a0cbe', '0x4d1158c0b48e5f2f22f20aafed669eb4baa5fbfa6152d530be584900e69e1dc7']
  const codes = await Promise.all([MORPHO,IRM,FACTORY].map(address => client.getCode({address,blockNumber})))
  codes.forEach((code,i) => { if (!code || keccak256(code) !== hashes[i]) throw Error('unverified_morpho_runtime') })
  if (!await client.readContract({address:MORPHO,abi,functionName:'isIrmEnabled',args:[IRM],blockNumber})) throw Error('irm_disabled')
  if (!await client.readContract({address:MORPHO,abi,functionName:'isLltvEnabled',args:[770000000000000000n],blockNumber})) throw Error('lltv_disabled')
  const bound = await client.readContract({address:IRM,abi:parseAbi(['function MORPHO() view returns (address)']),functionName:'MORPHO',blockNumber})
  if (bound.toLowerCase() !== MORPHO.toLowerCase()) throw Error('irm_binding')
  return codes.map((code,i) => ({address:[MORPHO,IRM,FACTORY][i],bytes:(code!.length-2)/2,codeHash:keccak256(code!)}))
}
