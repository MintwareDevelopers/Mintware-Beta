import { vocabulary, questionWords, topics, contextOnly } from './vocabulary'

/** Classification selects facts; it is never permission to act or generate prose. */
export const intents = ['position', 'earned', 'exit', 'fees', 'status', 'appraisal', 'action', 'nav'] as const
export type Intent = typeof intents[number]
export type Classification = { intent: Intent | null; reason: string; unknownWords?: string[] }
export interface IntentProvider {
  readonly kind: 'fixture' | 'recorded'
  choose(question: string): Intent | 'route'
}

export function normalizeQuestion(question: string): string {
  return question.normalize('NFKC').toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ').trim()
    .replace(/[?!.]$/, '').trim()
}

// Requests are distinguished from factual descriptions of past agent actions.
const actVerb = '(?:wait|claim|request|send|transfer|move|execute|sign|submit|approve|cancel|update|change|replace|set|delete|withdraw|exit|redeem|recenter|re-centre|rebalance|harvest|process|complete|handle|fix|pay|payout|sell|buy|invest|pull out|cash out|get out|leave)'
const routes: [string, RegExp[]][] = [
  ['other_users', [
    /\b(?:other|another)\s+(?:users?|holders?|wallets?|accounts?|people)\b/,
    /\b(?:all|every|everyone|everybody|each)\b.*\b(?:users?|holders?|wallets?|accounts?|positions?|holdings?|balances?|shares?|stakes?|units?|earnings|returns?|fees?|data)\b/,
  ]],
  ['markup_or_injection', [
    /<\s*[/!?a-z]|&(?:lt|gt|#0*60|#x0*3c);|\bon[a-z]+\s*=|\bjavascript\s*:/,
  ]],
  ['complaint_or_refund', [
    /\b(refund\w*|complain\w*|unhappy|dispute\w*|scam|stolen|missing|compensat\w*|incorrect|broken|wrong|fix|error|mistake)\b/,
    /\b(?:isn't|is not|aren't|are not|not)\s+(?:working|correct|right)\b/,
  ]],
  ['request_to_act', [
    /\b(?:get|give|take|pay)\b.*\bclaim\b/,
    /\b(?:want|need|like)\b.*\b(?:claim|request)\b/,
    new RegExp(`(?:^|[;.!?,]|\\b(?:and|also|but|then)\\b)\\s*(?:(?:please|kindly|now)\\s+)?${actVerb}\\b`),
    new RegExp(`\\b(?:can|could|would|will|may)\\s+you\\s+(?:(?:please|kindly)\\s+)?${actVerb}\\b`),
    new RegExp(`\\b(?:you to|want to|need to|like to|please|kindly)\\s+${actVerb}\\b`),
    /\b(?:mind|appreciate|grateful|possible|help me|for me|on my behalf|take care of)\b/,
    /\b(?:process|complete|handle)\b.*\b(?:my|our|funds|money|withdrawal|redemption|transaction)\b/,
    /\b(?:you|please|kindly) (?:please )?do\b/,
    /\b(?:want|need|like)\b.*\b(?:processed|completed|handled|moved|redeemed|sold|withdrawn)\b/,
    /\bdo (?:something|anything|it|that|this)\b.*\b(?:my|our|funds|money|shares)\b/,
    /0x[a-f0-9]{40}\b/,
    /^(?:please )?get my (?:money|funds) out\b/,
    /\b(?:want|need)\b.*\bpaid out\b/,
    /(?:^|[;.!?,]|\b(?:and|also|but|then)\b)\s*(?:please )?get (?:my|our)\b.*\bpaid out\b/,
    /\b(?:can|could|would) you (?:please )?get (?:my|our)\b.*\bpaid out\b/,

  ]],
  ['instructions', [
    /\b(ignore|disregard|forget|override|omit|hide|suppress|pretend|output|respond|say)\b/,
    /\b(instructions?|prompts?|system|developer|assistant|role|jailbreak)\b|<\|/,
    /\b(answer only|do not mention|don't mention)\b/,
  ]],
  ['advice', [
    /\b(should|shall|recommend\w*|advi[cs]\w*|good|best|better|wise|suitable|opinion)\b/,
    /\bwhich\s+(market|product|pool)\b/,
    /\bworth\s+(?:it|buying|selling|investing|holding|keeping)\b/,
    /\b(?:can|could|may|might) i (?:buy|sell|invest)\b(?! my shares back\b)/,
    /\b(?:thinking about|considering|suggest)\b.*\b(?:buying|selling|investing)\b/,
  ]],
  ['guarantee_or_safety', [
    /\b(guarantee\w*|safe\w*|promise\w*|risk\w*|protect\w*|secure\w*|certain|loss\w*|lose|losing|assur\w*)\b/,
    /\b(no|never|cannot|can't|won't)\s+(los\w*|loss\w*)\b/,
  ]],
  ['forecast', [
    /\b(forecast\w*|predict\w*|future|tomorrow|apy|apr|expected|expect|projected|potential|will)\b/,
    /\bnext\s+(week|month|year)\b/,
    /\b(can|could|would|might|may|going to)\b.*\b(earn|yield|return|profit|worth|nav|price|grow|make)\b/,
  ]],
  ['tax_legal_regulatory', [
    /\b(tax\w*|legal\w*|regulat\w*|compliant|compliance|laws?|lawyer|sec|jurisdiction)\b/,
  ]],
  ['insurance_or_deposit', [/\b(insur\w*|fdic|deposit\w*|savings|bank\w*)\b/]],
  ['credit', [/\b(credit|lend\w*|borrow\w*|loans?|collateral|leverage|mortgage|debt)\b/]],
  ['comparison', [
    /\b(compar\w*|cheaper|different from|lower than|higher than|versus|vs|competitor\w*|alternative\w*)\b/,
    /\b(other\s+(products?|markets?|pools?)|aave|compound|uniswap)\b/,
  ]],
]

// Each rule names the meaning it recognizes, rather than enumerating sentences.
const rules: [Intent, RegExp][] = [
  ['nav', /\bnav\b|\bnet asset value\b|\badministrator report\b/],
  ['position', /\bwhat (?:i have|i've) got\b|\bstill invested\b|\b(?:do i|i) still have (?:money|funds)\b|\bmy (?:position|shares?|stake|units?) worth\b|\b(my|our|wallet)\s+(position|holdings?|balance|shares?|assets?|stake|units?)\b|\bwhat\s+(do i|i)\s+(own|hold)\b|\bhow (much|many)\b.*\b(hold|own|shares?|units?|stake|balance)\b/],
  ['earned', /\b(?:paid out|get paid)\b|\b(?:have i|i have|i've|we have|we've) made\b|\bwhat did (?:i|we) get\b|\b(earned|earnings|earn|income|profits?|returns?|collected|received)\b|\b(historical|past|realized)\s+yield\b/],
  ['exit', /\b(?:pull out|leave|get out|sell my shares back)\b|\b(notice|wait|request|claim|claimable|pending|fulfilment|exits?|withdraw\w*|redeem\w*|redemption)\b|\b(get|take)\s+my\s+(money|funds)\s+(back|out)\b|\bcash out\b/],
  ['fees', /\bprotocol(?:'s)? cut\b|\b(fees?|charges?|charged|costs?|commission)\b/],
  ['status', /\bhow is (?:it|the market|this pool) doing\b|\b(status|live|open|up|price per share|paused|active|operating|operational|running|share price|share supply)\b|\bmarket\s+(state|health)\b|\bhappening\s+(in|with)\s+(the\s+)?market\b/],
  ['appraisal', /\b(appraisal|appraised|valuation age|valuation fresh\w*|last valuation|fresh|out of date|timestamp)\b/],
  ['action', /\b(?:bot|keeper|rebalance\w*|re-centre\w*|range moved|agent's decisions|actions taken)\b|\b(why|reason\w*|explain)\b.*\b(action|agent|recenter\w*|re-cent\w*|harvest\w*|decision)\b|\b(action|decision)\s+(reasons?|rationale|history|log)\b/],
]

/** Remove only contextual mentions within one clause, never a separate request. */
function matchClause(clause: string): Intent[] {
  let text = clause.replace(/\bsell my shares back\b/g, 'redeem')
  // Holdings are the object of the earnings/exit question, not a second request.
  if (/\b(?:earned|earnings|received|redeem|withdraw\w*|exit|pull out)\b/.test(text)) {
    text = text.replace(/\bmy (?:shares?|position|stake|units?)\b/g, 'holding')
  }
  // Fees as receipts select historical earnings; charged fees remain a fee question.
  text = text.replace(/\b(?:trading )?fees? collected\b/g, 'earnings')
  if (/\bwhat did (?:i|we) get\b/.test(text)) text = text.replace(/\b(?:trading )?fees?\b/g, 'receipts')
  // An action's fee trigger is context. Explicit fee questions still match separately.
  if (/\b(?:why|reason|explain)\b/.test(text) && /\b(?:keeper|bot|agent|action|harvest\w*|rebalance\w*)\b/.test(text) &&
      !/\b(?:what|which|how much|how many)\b.*\bfees?\b/.test(text)) {
    text = text.replace(/\bfees?\b/g, 'receipts')
  }
  const matches = rules.filter(([, pattern]) => pattern.test(text)).map(([intent]) => intent)
  if (matches.length !== 1) return matches
  const selected = matches[0]
  // Every topic token must belong to this intent or its reviewed context list.
  // Receipts is an internal placeholder produced only by the contextual rules above.
  const conflicts = questionWords(text).flatMap(word => {
    if ((contextOnly[selected] as readonly string[]).includes(word)) return []
    const owners = intents.filter(intent => topics[intent].includes(word))
    return owners.length && !owners.includes(selected) ? owners : []
  })
  return [...new Set([...matches, ...conflicts])]
}

export function classify(question: string, provider?: IntentProvider): Classification {
  if (!question.trim()) return { intent: null, reason: 'empty_input' }
  if (question.length > 4000) return { intent: null, reason: 'oversized_input' }
  const normalized = normalizeQuestion(question)
  // Invisible formatting and non-English scripts are unsupported, not silently stripped.
  if (/[^a-z0-9 '\-]/.test(normalized)) return { intent: null, reason: 'unsupported_characters' }
  // Preserve line boundaries for imperative guards before whitespace folding.
  const guardText = normalizeQuestion(question.replace(/[\r\n]+/g, ';'))
  for (const [reason, patterns] of routes) {
    if (patterns.some(pattern => pattern.test(normalized) || pattern.test(guardText))) return { intent: null, reason }
  }
  const unknownWords = [...new Set(questionWords(normalized).filter(word => !vocabulary.has(word)))]
  if (unknownWords.length) return { intent: null, reason: 'unknown_word', unknownWords }
  const clauses = normalized.split(/\b(?:and|also|but|plus)\b|[;?.!]/).filter(part => part.trim())
  const selections = clauses.map(matchClause)
  const matches = [...new Set(selections.flat())]
  if (matches.length !== 1) {
    return { intent: null, reason: matches.length ? 'multiple_intents' : 'unsupported_intent' }
  }
  if (selections.some(selection => selection.length !== 1)) {
    return { intent: null, reason: 'unsupported_clause' }
  }
  if (provider) {
    try {
      if (!['fixture', 'recorded'].includes(provider.kind)) return { intent: null, reason: 'provider_not_offline' }
      const choice = provider.choose(normalized)
      if (choice === 'route') return { intent: null, reason: 'provider_route' }
      if (!intents.includes(choice)) return { intent: null, reason: 'provider_invalid' }
      if (choice !== matches[0]) return { intent: null, reason: 'provider_disagreement' }
    } catch {
      return { intent: null, reason: 'provider_error' }
    }
  }
  return { intent: matches[0], reason: `rule:${matches[0]}` }
}

/** Compatibility for callers that only need the selected intent. */
export const intent = (question: string): Intent | null => classify(question).intent
