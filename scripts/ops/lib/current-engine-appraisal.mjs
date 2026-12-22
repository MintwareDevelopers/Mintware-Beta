// Same public envelope as lib/agentic/appraisal/signature.ts. No signer or credentials in this module.
export function initialAppraisal({ hook, chainId, tick, priceWad, observation, reportHash }) {
  if (chainId !== 84532 || priceWad <= 0n || observation < 0n || ![230280, -230280].includes(tick)) throw Error('invalid test RWA appraisal')
  return {
    domain: { name: 'MintwareRwaAppraisalHook', version: '1', chainId, verifyingContract: hook },
    types: { Appraisal: [
      { name: 'hook', type: 'address' }, { name: 'chainId', type: 'uint256' }, { name: 'tick', type: 'int24' },
      { name: 'priceWad', type: 'uint256' }, { name: 'timestamp', type: 'uint64' }, { name: 'validUntil', type: 'uint64' },
      { name: 'nonce', type: 'uint256' }, { name: 'reportHash', type: 'bytes32' }, { name: 'sourceEpoch', type: 'uint256' },
    ] }, primaryType: 'Appraisal',
    message: { hook, chainId: BigInt(chainId), tick, priceWad, timestamp: observation, validUntil: observation + 30n * 86400n,
      nonce: 0n, reportHash, sourceEpoch: 1n },
  }
}
