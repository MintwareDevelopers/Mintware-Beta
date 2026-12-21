import { agentRpcTransport } from '../rpc'
import { createPublicClient, parseAbi, type PublicClient } from 'viem'
import { agenticChains } from '../chains'
export const engineAbi = parseAbi([
  'error PoolMarkDeviationExceeded()',
  'error PrincipalCapExceeded()',
  'error InitialContributionTooSmall()',
  'error StaleMark()',
  'error NotActivated()',
  'function deposit(uint256 amount0,uint256 amount1,uint256 minSharesOut) returns (uint256 sharesMinted)',
  'function withdraw(uint256 shares,address recipient,uint256 minAmount0,uint256 minAmount1) returns (uint256 burned,uint256 amount0Out,uint256 amount1Out)',
  'function permissionsAdapter() view returns (address)',
  'function isAllowed(address account,bytes2 flags) view returns (bool)',
  'event Deposited(address indexed account,uint256 amount0,uint256 amount1,uint256 shares)',
  'event Withdrawn(address indexed account,address indexed recipient,uint256 sharesBurned,uint256 amount0,uint256 amount1)',
])
export type JourneyClient = Pick<
  PublicClient,
  | 'getChainId'
  | 'getBlockNumber'
  | 'getBlock'
  | 'getCode'
  | 'readContract'
  | 'simulateContract'
  | 'estimateContractGas'
  | 'getTransaction'
  | 'getTransactionReceipt'
>
export function journeyClient(chainId: number): JourneyClient {
  const c = agenticChains[chainId]
  if (!c) throw Error('unsupported_chain')
  return createPublicClient({
    transport: agentRpcTransport(c),
  })
}
