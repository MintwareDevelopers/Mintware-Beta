// =============================================================================
// ERC-8004 identity ownership check for POST /api/agents/register
// (self-audit 2026-12 API-AUTH-06).
//
// A registering wallet may only link an ERC-8004 token id it actually owns in the
// ERC-8004 Identity Registry on Base mainnet. The reader is a separate module so
// tests can mock it; it never guesses — any read failure is reported as
// `unverifiable` and the route fails closed.
// =============================================================================

import { BaseError, ContractFunctionRevertedError, createPublicClient, http } from 'viem'
import { base } from 'viem/chains'

export const ERC8004_IDENTITY_REGISTRY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432' as const

const OWNER_OF_ABI = [
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
] as const

export type Erc8004OwnerResult =
  | { ok: true; owner: string }
  | { ok: false; reason: 'not_found' | 'unverifiable' }

function rpcUrl(): string {
  return process.env.ERC8004_RPC_URL || process.env.BASE_RPC_URL || 'https://mainnet.base.org'
}

/** Reads `ownerOf(tokenId)` from the ERC-8004 Identity Registry on Base (8453). */
export async function readErc8004Owner(tokenId: bigint): Promise<Erc8004OwnerResult> {
  try {
    const client = createPublicClient({ chain: base, transport: http(rpcUrl(), { timeout: 8_000, retryCount: 1 }) })
    const owner = await client.readContract({
      address: ERC8004_IDENTITY_REGISTRY,
      abi: OWNER_OF_ABI,
      functionName: 'ownerOf',
      args: [tokenId],
    })
    return { ok: true, owner: owner.toLowerCase() }
  } catch (err) {
    // ownerOf reverts for a nonexistent token; anything else (RPC failure, malformed
    // response) is unverifiable. Both are refused by the route.
    if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError)) {
      return { ok: false, reason: 'not_found' }
    }
    return { ok: false, reason: 'unverifiable' }
  }
}
