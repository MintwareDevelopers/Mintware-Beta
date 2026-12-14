import { toFunctionSelector } from 'viem'
import { loadFixture } from './fixtures'
import { sha256 } from '../sources'

export async function wrapperFixture() {
  const {intake, evidence} = await loadFixture('synthetic-land-note')
  intake.assetId = 'synthetic-wrapper'
  const source = evidence.sources[0]
  const text = 'Only buying and redeeming with the issuer require eligible counterparties. Holding is unrestricted. The issuer accepts wrapper custody, cannot arbitrarily refuse transfers and can freeze underlying accounts. Valuation uses the issuer published mark. Controls: pauseStatus() and frozen(address). The issuer commits to keep the wrapper allowlisted and provide a forced-redemption path. The underlying is non-rebasing without a multiplier; exact transfer deltas are rehearsed on a local fork. eligible(address) is the boolean compliance view. The configured fee sink is the treasury Safe.'
  source.sections[0].text += '\ntransferRestrictions: issuer_wrapper\n'+text
  source.rows!.find(r => r.label === 'transferRestrictions')!.value = 'issuer_wrapper'
  source.sections[0].text += '\nredemption: instant redemption'
  source.rows = [...source.rows!.filter(r => r.label !== 'redemption'), {label:'redemption',value:'instant redemption',page:1}]
  evidence.extraction.redemption = {status:'stated',value:'instant redemption',citations:[{sourceId:source.sourceId,page:1,quote:'redemption instant redemption'}]}
  source.contentHash = sha256(source.sections[0].text)
  evidence.bundle.sources = structuredClone(evidence.sources)
  intake.documents = evidence.sources.map(({sourceId, contentHash}) => ({sourceId, contentHash}))
  evidence.extraction.transferRestrictions = {status:'stated', value:'issuer_wrapper', citations:[{sourceId:source.sourceId, page:1, quote:'transferRestrictions issuer_wrapper'}]}
  const citation = {sourceId:source.sourceId, contentHash:source.contentHash, page:1, quote:text}
  const established = (value:boolean) => ({value, citation})
  const addr = (char:string) => `0x${char.repeat(40)}`
  evidence.wrapper = {redemption:evidence.extraction.redemption, underlying:intake.tokenAddresses[0], issuer:addr('1'), operators:[addr('2')],
    feeSink:addr('5'), issuerCommitment:established(true), expectedNonRebasing:established(true), compliance:{type:'isVerified',verifiedSelector:toFunctionSelector('eligible(address)'),transferSelector:'0x00000000',rebaseSelector:'0x00000000',citation},
    holdingRestricted:established(false), issuerMayRefuseTransfer:established(false), eligibleMintRedeem:established(true), wrapperCustody:established(true), issuerFreezePower:established(true),
    controls:{pauseSelector:toFunctionSelector('pauseStatus()'),freezeSelector:toFunctionSelector('frozen(address)'),citation},
    market:{kind:'MarketEngine', quoteAsset:addr('3'), owner:addr('4'), priceSource:citation},
  }
  delete evidence.proposal
  return {intake, evidence}
}
