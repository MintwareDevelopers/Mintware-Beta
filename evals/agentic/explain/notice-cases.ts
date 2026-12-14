import { FactSchema } from '../../../lib/agentic/facts/schema'
import { checkNotices } from '../../../lib/agentic/facts/notices'
const price = FactSchema.parse({factId:'valuation',field:'markOrNavSource',type:'price_source',status:'stated',value:{kind:'manager_valuation',appliesTo:'valuation',publisher:'Managing Members',frequency:'quarterly'},citations:[]})
const route = FactSchema.parse({factId:'route',field:'redemption',type:'redemption_route',status:'stated',value:{via:'issuer',who:null,payoutAsset:'USDC',deliveryLocation:'London'},citations:[]})
export const noticeCases = [
  'Not stated in the documents: the price publisher.',
  'Not stated in the documents: the price frequency.',
  'Not stated in the documents: how the price is set.',
  'Not stated in the documents: the redemption payout asset.',
  'Not stated in the documents: the delivery location.',
  'A fact about how the price is set needs review and is not shown.',
  'A fact about how to get your money or assets back needs review and is not shown.',
  'For the valuation price, the documents do not state the price publisher.',
  'For redemption through the issuer, the documents do not state the delivery location.',
  'How the price is set: unknown. See the reviewed dossier.',
].map(plain => ({ plain, checks: checkNotices([price,route], [plain]), accepted: checkNotices([price,route],[plain]).length === 0 }))
