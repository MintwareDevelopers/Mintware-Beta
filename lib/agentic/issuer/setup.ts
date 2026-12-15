import { concat, decodeAbiParameters, encodeAbiParameters, encodeDeployData, erc20Abi, isAddress, keccak256, zeroAddress, type Address, type Hex, type PublicClient } from 'viem'
import type { WrapperPackage } from '../onboarding/wrapper'
import { RWA_WRAPPER_ABI } from '@/lib/web3/artifacts/mintwareRwaWrapper'
import { RWA_WRAPPER_CREATION_CODE } from '@/lib/web3/artifacts/mintwareRwaWrapperCreation'

export type IssuerAdmission = { underlying: Address; runtimeCodeHash: Hex; adminSelector: Hex;
  constructor: WrapperPackage['constructor']; disclosures: string[] }
export type AssetCheck = { id: string; pass: boolean; message: string }
export type AssetReport = { underlying: Address; issuer: Address; block: string; checks: AssetCheck[]; passed: boolean }
type Reader = Pick<PublicClient, 'getChainId' | 'getBlockNumber' | 'getCode' | 'call' | 'readContract'>
const zeroSelector = '0x00000000'
export function validAddress(value: string): value is Address { return isAddress(value, { strict: false }) && value.toLowerCase() !== zeroAddress }

/** Every read is pinned to one block. Failed/unknown controls never mean "absent". */
export async function checkIssuerAsset(client: Reader, underlying: Address, issuer: Address, admission?: IssuerAdmission): Promise<AssetReport> {
  if (!validAddress(underlying) || !validAddress(issuer)) throw Error('Enter a nonzero token and issuer address.')
  if (await client.getChainId() !== 84532) throw Error('Use Base Sepolia testnet.')
  const blockNumber = await client.getBlockNumber()
  const checks: AssetCheck[] = []
  const check = async (id: string, success: string, failure: string, read: () => Promise<boolean>) => {
    try { const pass = await read(); checks.push({ id, pass, message: pass ? success : failure }) }
    catch { checks.push({ id, pass: false, message: `${failure} The chain read failed or returned an unknown value.` }) }
  }
  await check('code', 'Token contract found.', 'No token contract code is available.', async () => {
    const code = await client.getCode({address: underlying, blockNumber}); return !!code && code !== '0x'
  })
  await check('powers', 'Admin powers and non-upgradeable code match the reviewed Template C admission.', 'Unknown or changed admin powers. Operator review is required; this token is refused.', async () => {
    if (!admission || admission.underlying.toLowerCase() !== underlying.toLowerCase()) return false
    const code = await client.getCode({address: underlying, blockNumber})
    return !!code && keccak256(code) === admission.runtimeCodeHash
  })
  const call = async (selector: Hex, suffix: Hex = '0x') => {
    const { data } = await client.call({to: underlying, data: concat([selector, suffix]), blockNumber})
    if (!data || data.length !== 66) throw Error('Invalid control response')
    return data
  }
  const bool = async (selector: string, absent: boolean, suffix: Hex = '0x') => {
    if (selector === zeroSelector) return absent // Absence must already be established by reviewed evidence.
    const data = await call(selector as Hex, suffix)
    if (BigInt(data) !== 0n && BigInt(data) !== 1n) throw Error('Invalid boolean')
    return decodeAbiParameters([{type:'bool'}], data)[0]
  }
  if (checks.every(c => c.pass) && admission) {
    const [, , pause, freeze, , controls] = admission.constructor
    const account = encodeAbiParameters([{type:'address'}], [issuer])
    await Promise.all([
      check('admin', 'Connected wallet is the reviewed token issuer.', 'Connect the token issuer wallet; admin identity does not match.', async () =>
        decodeAbiParameters([{type:'address'}], await call(admission.adminSelector))[0].toLowerCase() === issuer.toLowerCase() && admission.constructor[1].toLowerCase() === issuer.toLowerCase()),
      check('metadata', 'Token name, symbol and decimals are readable.', 'Token metadata is unavailable.', async () => {
        const [name, symbol, decimals] = await Promise.all((['name','symbol','decimals'] as const).map(functionName => client.readContract({address:underlying, abi:erc20Abi, functionName, blockNumber})))
        return typeof name === 'string' && name.length > 0 && typeof symbol === 'string' && symbol.length > 0 && typeof decimals === 'number'
      }),
      check('rebase', 'Non-rebasing admission confirmed.', 'Rebasing tokens are refused.', async () => controls.expectedNonRebasing && !await bool(controls.rebaseSelector, false)),
      check('pause', 'Underlying is not paused.', 'Underlying is paused; wrapping cannot proceed.', async () => !await bool(pause, false)),
      check('freeze', 'Issuer account is not frozen.', 'Issuer account is frozen.', async () => !await bool(freeze, false, account)),
      check('verified', 'Issuer meets the underlying eligibility check.', 'Issuer is not eligible under the underlying rules.', () => bool(controls.verifiedSelector, true, account)),
      check('transfer', 'Reviewed transfer selector accepts the issuer probe.', 'Underlying transfer check refused the issuer probe.', () => bool(controls.transferSelector, true,
        encodeAbiParameters([{type:'address'},{type:'address'},{type:'uint256'}], [issuer,issuer,0n]))),
    ])
  }
  return {underlying, issuer, block:String(blockNumber), checks, passed:checks.every(c => c.pass)}
}

export type IssuerTerms = { noticeHours: string; feeSink: string }
export function issuerDeployment(admission: IssuerAdmission, report: AssetReport, issuer: Address, terms: IssuerTerms) {
  if (!report.passed || !report.checks.length || report.checks.some(c => !c.pass) || report.underlying.toLowerCase() !== admission.underlying.toLowerCase() || report.issuer.toLowerCase() !== issuer.toLowerCase() || admission.constructor[1].toLowerCase() !== issuer.toLowerCase()) throw Error('Run the asset checks with the connected issuer wallet.')
  return issuerDeploymentData(admission, issuer, terms)
}
/** Also used to verify a recovered transaction; it does not authorize signing. */
export function issuerDeploymentData(admission: IssuerAdmission, issuer: Address, terms: IssuerTerms) {
  if (!validAddress(issuer) || admission.constructor[1].toLowerCase() !== issuer.toLowerCase()) throw Error('Issuer wallet does not match the reviewed admission.')
  if (!validAddress(terms.feeSink)) throw Error('Enter a nonzero fee sink address.')
  if (!/^[1-9][0-9]*$/.test(terms.noticeHours) || !Number.isSafeInteger(Number(terms.noticeHours) * 3600)) throw Error('Notice must be a positive whole number of hours.')
  const [, , pause, freeze, freezeEnabled, controls] = admission.constructor
  const args = [admission.underlying, issuer, pause as Hex, freeze as Hex, freezeEnabled,
    {...controls, feeSink:terms.feeSink as Address, verifiedSelector:controls.verifiedSelector as Hex, transferSelector:controls.transferSelector as Hex, rebaseSelector:controls.rebaseSelector as Hex}, 1] as const
  return { account:issuer, chainId:84532 as const, data:encodeDeployData({abi:RWA_WRAPPER_ABI, bytecode:RWA_WRAPPER_CREATION_CODE, args}),
    args, noticeSeconds:Number(terms.noticeHours) * 3600 }
}
