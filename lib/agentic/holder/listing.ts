import deployments from '@/config/deployments.json'
import policy from '@/config/agentic/test-wrapper.json'
import { isAddress, zeroAddress, type Address } from 'viem'

export type HolderListing = { id: string; address: Address; underlying: Address; chainId: number; deployBlock: number; noticeSeconds: number }
// Explicit wrapper catalog; never infer a wrapper from unrelated deployment entries.
export function holderListing(id: string, raw = deployments.testnet['base-sepolia'].MintwareTestRwaWrapper as unknown as Record<string, unknown>): HolderListing | 'pending' | null {
  if (id !== policy.id) return null
  if (raw.status === 'pending-broadcast') return 'pending'
  const validAddress = (v: unknown): v is Address => typeof v === 'string' && isAddress(v) && v !== zeroAddress
  if (raw.status !== 'testnet' || raw.chainId !== policy.chainId || !validAddress(raw.address) || !validAddress(raw.underlying) || raw.address.toLowerCase() === raw.underlying.toLowerCase() || !Number.isSafeInteger(raw.deployBlock) || Number(raw.deployBlock) <= 0) return null
  return { id, address: raw.address, underlying: raw.underlying, chainId: policy.chainId, deployBlock: Number(raw.deployBlock), noticeSeconds: policy.redemptionNoticeSeconds }
}
