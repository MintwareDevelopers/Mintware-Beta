import { agenticChains } from '../chains'
import type { PolicyFact, OnboardingPackage } from './types'
export function selectTemplate(
  chainId: number,
  facts: PolicyFact[],
  issuerRefusesTransfer: string[],
  mintRedeemEligible = false,
  poolChoice: 'existing_third_party' | 'liquid' = 'existing_third_party',
): Pick<OnboardingPackage, 'template' | 'templateReasons'> {
  const get = (field: PolicyFact['field']) =>
    facts.find((f) => f.field === field && f.status === 'verified')
  const transfer = get('transfer_policy')
  const price = get('price_policy')
  const token = get('token_address')
  const reasons = [transfer, price, token].flatMap((f) => (f ? [`${f.factId}: ${f.value}`] : []))
  const result = (template: OnboardingPackage['template'], reason: string) => ({
    template,
    templateReasons: [...reasons, reason],
  })
  if (issuerRefusesTransfer.length) return result('escalate', 'issuer may refuse any transfer')
  if (facts.some((f) => f.status === 'conflicting'))
    return result('escalate', 'Conflicting blocking facts must be resolved.')
  if (transfer?.value === 'holding_restricted') return result('escalate', 'holder_restriction: wrapping cannot circumvent restricted holding')
  if (transfer?.value === 'issuer_wrapper' && mintRedeemEligible)
    return result('C_issuer_wrapper', 'Issuer-cooperative mint/redeem; unrestricted holding and open secondary wX transfers require verified wrapper evidence.')
  if (transfer?.value === 'freely_transferable' && price?.value === 'oracle') {
    const chain = agenticChains[chainId]
    const cfg = chain?.launch
    if (
      cfg &&
      cfg.asset === token?.value &&
      chain.feeds?.[cfg.paxgFeed] &&
      chain.feeds?.[cfg.quoteFeed]
    )
      return result(
        'A_open_oracle',
        `${poolChoice === 'liquid' ? 'Our own pool with liquid mode' : 'Existing third-party pool'}. Configured external feeds on ${chain.name}; ${transfer.factId}, ${price.factId}, ${
          token!.factId
        }.`,
      )
    return result('escalate', 'No configured external price feed for this token and chain.')
  }
  if (transfer?.value === 'permissioned' && ['appraisal', 'issuer'].includes(price?.value ?? ''))
    return result(
      'B_permissioned_pool',
      `Permissioned holding with issuer valuation (${transfer.factId}, ${price!.factId}).`,
    )
  return result('escalate', 'No template fits the established transfer and pricing facts.')
}
