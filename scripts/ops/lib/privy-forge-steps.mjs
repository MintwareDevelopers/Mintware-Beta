import { getContractAddress, isAddress } from 'viem'

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()

/** Validate the complete unsigned plan before asking Privy to sign any transaction. */
export function validateSteps(steps, { owner, chainId, nonce, allowedValues = {}, allowMainnetReadOnly = false }) {
  const mainnet = allowMainnetReadOnly && Number(chainId) === 4663
  if (!isAddress(owner) || !(mainnet || [84532, 46630].includes(Number(chainId)))) throw Error('invalid seat or unsupported chain')
  if (mainnet && Object.keys(allowedValues).length) throw Error('mainnet read-only steps carry no value')
  if (!Array.isArray(steps) || steps.length === 0) throw Error('simulation produced no steps')
  for (const [i, s] of steps.entries()) {
    const fail = (why) => { throw Error(`step ${i + 1} (${s.name}): ${why}`) }
    if (!same(s.from, owner)) fail('sender differs from Privy seat')
    if (s.chainId == null || BigInt(s.chainId) !== BigInt(chainId)) fail('wrong chain')
    if (s.nonce == null || BigInt(s.nonce) !== BigInt(nonce) + BigInt(i)) fail('nonce gap or stale simulation')
    if (BigInt(s.value ?? 0) !== BigInt(allowedValues[i] ?? 0)) fail('unexpected value')
    if (BigInt(s.gas ?? 0) <= 0n) fail('missing gas estimate')
    if (!/^0x(?:[a-fA-F0-9]{2})*$/.test(s.input ?? s.data ?? '')) fail('invalid calldata')
    if (!s.to) {
      const predicted = getContractAddress({ from: owner, nonce: BigInt(s.nonce) })
      if (!same(s.predicted, predicted)) fail('CREATE address mismatch')
    } else if (!isAddress(s.to)) fail('invalid target')
    else if (s.predicted) fail('CREATE must not have a target')
  }
  return steps
}

export function validateCreateReceipt(step, receipt) {
  if (step.predicted && !same(step.predicted, receipt.contractAddress)) {
    throw Error(`CREATE address mismatch: landed at ${receipt.contractAddress}, expected ${step.predicted}`)
  }
}

// Robinhood mainnet (4663) is reachable only for an explicitly read-only deploy (stock-mainnet-mark.mjs).
export function rehearsalRpc(chainId, local, { allowMainnetReadOnly = false } = {}) {
  if (Number(chainId) === 4663 && allowMainnetReadOnly) {
    if (local !== undefined && local !== null) throw Error('no rehearsal RPC override on mainnet')
    return 'https://rpc.mainnet.chain.robinhood.com'
  }
  if (![84532, 46630].includes(Number(chainId))) throw Error('CHAIN must be 84532 or 46630')
  if (local !== undefined && local !== null) {
    const port = local.match(/^http:\/\/127\.0\.0\.1:([0-9]+)$/)?.[1]
    if (!port || Number(port) < 1 || Number(port) > 65535) {
      throw Error('LAUNCH_REHEARSAL_RPC must be http://127.0.0.1:<port>')
    }
    return local
  }
  return Number(chainId) === 84532 ? 'https://base-sepolia-rpc.publicnode.com' : 'https://rpc.testnet.chain.robinhood.com'
}
