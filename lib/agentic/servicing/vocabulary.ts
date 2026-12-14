/** Reviewed closed English vocabulary. No stemming, inferred words, or runtime additions.
 * Apostrophes and hyphens stay inside tokens: unknown compounds cannot hide a word.
 * Topic overlap is explicit; phrase rules still have to select exactly one intent.
 */
const words = (text: string): readonly string[] => Object.freeze(text.split(/\s+/).filter(Boolean))

export const frames = words(`
  a about am an and are as at be been but by can check could currently describe did do does
  during explain far find for from get give got had has have here how i i've in is it last
  latest list many me mine much my of on our out per please read recorded right see show
  so still summarize tell that the there these this those to today was we we've were
  what when where whether which why with would yesterday you
`)
export const domain = words(`
  amount amounts anything applied available back block breakdown current date engine figures
  funds holders market information large money month now period personal pinned pool property protocol
  protocol's recent recently report seconds simulation snapshot steps time token totals trading
  verified wallet week work worth
`)
export const topics = Object.freeze({
  position: words('position positions holding holdings balance balances share shares asset assets stake stakes unit units own hold invested'),
  earned: words('earn earned earnings income profit profits return returns collected received historical past realized yield accrued paid made'),
  // T39.1: queue mechanics only; imperative request/claim/wait guards still win.
  exit: words('exit exits withdrawal withdrawals withdraw withdrawing withdrawn redeem redeemed redeeming redemption cash pull leave notice wait request claim claimable pending fulfilment'),
  fees: words('fee fees charge charges charged cost costs commission cut'),
  status: words('status state health live open up price supply paused active operating operational running happening doing'),
  appraisal: words('appraisal appraised valuation age old fresh freshness stale timestamp gone'),
  action: words("action actions agent agent's bot keeper keeper's act decision decisions reason reasons rationale history log recenter recentered recentering re-center re-centered re-centre re-centred rebalance rebalanced rebalancing range moved move harvest harvested harvesting prompted occurred taken take triggered made"),
  nav: words('nav net asset value administrator approved source reporting cadence'),
})

// Only these topic words may be context for the selected intent. Fee context for
// earned/action and holding context for earned/exit also require the clause rules.
export const contextOnly = Object.freeze({
  position: words('value'),
  earned: words('holding fee fees'),
  exit: words('holding share shares unit units stake position take'),
  fees: words('taken'),
  status: words('share shares'),
  appraisal: words('asset'),
  action: words('fee fees'),
  nav: words(''),
})

export const vocabulary: ReadonlySet<string> = new Set([
  ...frames, ...domain, ...Object.values(topics).flat(), ...Object.values(contextOnly).flat(),
  // Phrase components, with meaning determined by the existing intent rules.
  ...words('sell doing invested want need'),
])

export function questionWords(question: string): string[] {
  return question.split(' ').filter(Boolean)
}
