import { keccak256, toFunctionSelector } from 'viem'
import { issuerAdmissions } from './admissions'
import { wrapperFixture } from '../onboarding/wrapper-fixtures'
export async function admissionFixture() {
  const fixture = await wrapperFixture()
  const evidence = fixture.evidence.wrapper!
  evidence.compliance.rebaseSelector = toFunctionSelector('isRebasing()')
  evidence.compliance.type = 'combined'
  evidence.compliance.transferSelector = toFunctionSelector('canTransfer(address,address,uint256)')
  const admission = issuerAdmissions([{runtimeCodeHash:keccak256('0x1234'), adminSelector:toFunctionSelector('issuer()'), reviewedNonUpgradeable:true, evidence, sources:fixture.evidence.sources}])[0]
  return {admission, fixture}
}
