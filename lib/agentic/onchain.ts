import { agentRpcTransport } from './rpc'
import { createPublicClient, parseAbi, keccak256, type Address } from 'viem'
import { sha256, type Source } from './sources'
export type OnchainEvidence = {
  chainId: number; address: Address; blockNumber: string; observedAt: string
  name: string | null; symbol: string | null; decimals: number; totalSupply: string | null
  probes: Record<string, string | boolean | null>; source: Source
  codeHash?: string
}
const signatures = {
  name: 'function name() view returns (string)', symbol: 'function symbol() view returns (string)',
  decimals: 'function decimals() view returns (uint8)', totalSupply: 'function totalSupply() view returns (uint256)',
  identityRegistry: 'function identityRegistry() view returns (address)', compliance: 'function compliance() view returns (address)',
  paused: 'function paused() view returns (bool)', owner: 'function owner() view returns (address)',
  isBlacklisted: 'function isBlacklisted(address) view returns (bool)',
  isWhitelisted: 'function isWhitelisted(address) view returns (bool)',
} as const
export async function readOnchain(chainId: number, address: Address, config: Record<number, { rpcUrl: string }>): Promise<OnchainEvidence> {
  if (!Number.isSafeInteger(chainId) || !config[chainId]) throw new Error('unsupported_chain')
  const client = createPublicClient({ transport: agentRpcTransport(chainId, { primary: config[chainId].rpcUrl }) })
  if (await client.getChainId() !== chainId) throw new Error('rpc_chain_mismatch')
  const blockNumber = await client.getBlockNumber()
  const code = await client.getCode({ address, blockNumber })
  if (!code || code === '0x') throw new Error('token_has_no_code')
  const entries = await Promise.all(Object.entries(signatures).map(async ([key, signature]) => {
    try {
      const value = await client.readContract({ address, abi: parseAbi([signature]), functionName: key as keyof typeof signatures,
        args: key.startsWith('is') ? [address] : [], blockNumber })
      return [key, typeof value === 'bigint' ? value.toString() : value] as const
    } catch { return [key, null] as const }
  }))
  const values = Object.fromEntries(entries)
  if (typeof values.decimals !== 'number' || !Number.isInteger(values.decimals) || values.decimals < 0 || values.decimals > 255) throw new Error('decimals_unavailable')
  const probes: OnchainEvidence['probes'] = Object.fromEntries(entries.filter(([key]) => !['name','symbol','decimals','totalSupply'].includes(key)).map(([key, value]) => [key, typeof value === 'number' ? String(value) : value]))
  for (const [key, slot] of Object.entries({
    implementation: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',
    admin: '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103',
  })) {
    try { probes[key] = await client.getStorageAt({ address, slot: slot as `0x${string}`, blockNumber }) ?? null }
    catch { probes[key] = null }
  }
  const observedAt = new Date().toISOString()
  const data = { chainId, address, blockNumber: blockNumber.toString(), observedAt, codeHash: keccak256(code),
    name: typeof values.name === 'string' ? values.name : null, symbol: typeof values.symbol === 'string' ? values.symbol : null, decimals: values.decimals, totalSupply: typeof values.totalSupply === 'string' ? values.totalSupply : null, probes }
  const text = JSON.stringify(data)
  return { ...data, source: { sourceId: `onchain-${chainId}-${address}-${blockNumber}`, url: `https://evidence.invalid/evm/${chainId}/${address}/${blockNumber}`,
    contentHash: sha256(text), fetchedAt: observedAt, sections: [{ page: 1, text }] } }
}
