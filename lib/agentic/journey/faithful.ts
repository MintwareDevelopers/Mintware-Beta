import type { Verified } from '../dossier/schema'

export type Field = Verified[keyof Verified]
export type Check =
  | 'status'
  | 'tokens'
  | 'polarity'
  | 'forbidden'
  | 'order'
  | 'scope'
  | 'qualifiers'
function normalize(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[’‘]/g, "'")
    .replace(/[‐‑–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const words =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split(
    ' ',
  )
const small: Record<string, number> = Object.fromEntries(words.map((word, i) => [word, i]))
small.thirty = 30
const scales: Record<string, number> = {
  hundred: 100,
  thousand: 1000,
  million: 1e6,
  billion: 1e9,
  k: 1000,
  m: 1e6,
  bn: 1e9,
}
// Sentence-start name classification only; these words are NOT free content.
const tokenCommonWords = new Set(
  `
  a an the this these those it its you your we our they their them he she is are was were be been
  being has have had do does did can could may might will would should of to in on at by for from with
  as and or but if then than so that which who whose when where how what any some all each every both
  either neither other same such into out up down over under after before between through per about
  against also still instead however yet only no not unknown unclear stated documented established
  sources source documents document field information says say means mean gives give gets get allows
  allow lasts last takes take happens happens named name specific current directly generally earlier
  later first next least most more less minimum maximum required requires require needed need applies
  apply fee fees cost costs payment paid pay price prices amount amounts buy buying sell selling
  redeem redemption purchase purchases trade trading transfer transfers hold holds held holding owns
  ownership underlying shares share fund funds issuer issued issues custodian custody investor
  investors holder holders person persons customer customers account accounts asset assets token
  tokens gold backing backed bank wire money cash day days business calendar time hours hour minutes
  minute seconds second weeks week months month years year one-to-one limit limits limited delay
  delays method methods publish publishes published debt claim claims report reports rights right
  documents disagree conflicting terms details value values comes come remains remain exposure legal
  beneficial physical delivery full unnamed available unavailable even without solely unless except
  must
`
    .trim()
    .split(/\s+/),
)
const numberWord = [...Object.keys(small), 'hundred', 'thousand', 'million', 'billion'].join('|')
const numberPattern = `(?:[+-]?(?:\\d[\\d,]*(?:\\.\\d+)?|\\.\\d+)(?:\\s*(?:billion|million|thousand|hundred|bn|[km]))?\\b|(?:${numberWord})(?:[ -]+(?:and[ -]+)?(?:${numberWord}))*)`

function decimalScale(raw: string, power: number): string {
  const [whole, fraction = ''] = raw.split('.')
  const integer = BigInt((whole || '0') + fraction)
  const sign = integer < 0n ? '-' : ''
  const digits = (integer < 0n ? -integer : integer).toString()
  if (digits === '0') return '0'
  const places = fraction.length - power
  if (places <= 0) return sign + digits + '0'.repeat(-places)
  const padded = digits.padStart(places + 1, '0')
  return `${sign}${padded.slice(0, -places)}.${padded.slice(-places)}`.replace(/\.?0+$/, '')
}

function numberValue(raw: string): string {
  const text = raw.replace(/,/g, '').toLowerCase()
  const digits = /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([a-z]+)?$/.exec(text)
  if (digits) return decimalScale(digits[1], Math.log10(scales[digits[2]] ?? 1))
  let total = 0n
  let group = 0n
  for (const word of text.split(/[ -]+/)) {
    if (word in small) group += BigInt(small[word])
    else if (word === 'hundred') group = (group || 1n) * 100n
    else if (word in scales) {
      total += (group || 1n) * BigInt(scales[word])
      group = 0n
    }
  }
  return String(total + group)
}

// Explicit aliases, not a model or a locale-sensitive date parser.
const aliases: [RegExp, string][] = [
  [/\b(?:united states(?: of america)?|u\.?s\.?a?\.?)\b/gi, 'US'],
  [/\b(?:united kingdom|u\.?k\.?)\b/gi, 'UK'],
  [/\b(?:british virgin islands|bvi)\b/gi, 'BVI'],
  [/\b(?:swiss|switzerland)\b/gi, 'Switzerland'],
  [/\b(?:us dollars?|usd)\b|\$/gi, 'USD'],
  [/\b(?:euros?|eur)\b|€/gi, 'EUR'],
  [/\b(?:pounds sterling|gbp)\b|£/gi, 'GBP'],
]
const regions = new Intl.DisplayNames(['en'], { type: 'region' })
const countryNames = `
  AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV
  BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER
  ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU
  ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT
  LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL
  NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH
  SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM
  US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW
`
  .trim()
  .split(/\s+/)
  .map((code) => regions.of(code)!)
const commonCapitals = new Set(
  `
  a an the this these those it its you your we our they their only no not unknown unclear sources
  source documents document issuer holders token tokens primary secondary each fully offered
  redemption purchases purchasing buying selling trading transfers transfer minimum maximum other
  detailed stated published observed note verified additional prospective applies underlying quarterly
  daily monthly prices price fund legal stock contractual account customers customer
`
    .trim()
    .split(/\s+/),
)

/** Conservative lexical guard, not semantic entailment. Units remain attached to amounts;
 * proper-name words are checked even at sentence start. Sources stay visible in the UI. */
function tokenize(input: string) {
  let text = input
    .normalize('NFKC')
    .replace(/[\uE000\uE001]/g, '')
    .replace(/[‐‑–—]/g, '-')
  const tokens = new Set<string>()
  const atoms: string[] = []
  const atom = (value: string) => {
    tokens.add(value)
    atoms.push(value)
    return `\uE000${atoms.length - 1}\uE001`
  }
  for (const [pattern, canonical] of aliases) text = text.replace(pattern, canonical)
  for (const name of countryNames) {
    const pattern = new RegExp(`\\b${escape(name)}\\b`, 'gi')
    text = text.replace(pattern, () => {
      return atom(`place:${normalize(name)}`)
    })
  }
  // Dates and times are indivisible: swapping their components must not pass.
  text = text.replace(
    /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/:]\d{1,2}(?:[/:]\d{2,4})?|(?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2},? \d{4}|T\s*\+\s*\d+)\b/gi,
    (match) => {
      return atom(`date:${normalize(match).replace(/\s+/g, '')}`)
    },
  )
  text = text.replace(
    /\b(?:(?:next|same|several|few) (?:business |calendar )?(?:days?|weeks?|months?|years?)|daily|weekly|monthly|quarterly|annually)\b/gi,
    (match) => {
      return atom(`duration:${normalize(match)}`)
    },
  )
  const quantity = new RegExp(
    `(?:(USD|EUR|GBP)\\s*)?(${numberPattern})(?:[ -]*(%|percent(?:age)?|basis points?|bps|(?:business|calendar) days?|days?|weeks?|months?|years?|hours?|minutes?|seconds?|USD|EUR|GBP))?`,
    'gi',
  )
  text = text.replace(
    quantity,
    (
      match,
      currency: string | undefined,
      raw: string,
      suffix: string | undefined,
      offset: number,
    ) => {
      // Do not split digits out of a ticker, address or contract standard.
      if (offset > 0 && /[\w\uE000]/.test(text[offset - 1])) return match
      let unit = normalize(suffix ?? '')
      let value = numberValue(raw)
      if (/^(?:bps|basis points?)$/.test(unit)) {
        value = decimalScale(value, -2)
        unit = '%'
      }
      if (/^percent/.test(unit)) unit = '%'
      unit = unit.replace(/s$/, '')
      return atom(`quantity:${value}:${normalize(currency ?? '') || unit}`)
    },
  )
  // Keep digit-bearing identifiers intact, including lowercase contract standards.
  for (const match of text.matchAll(/\b(?:[a-z]+[a-z0-9]*\d[a-z0-9]*|\d+[a-z]+[a-z0-9]*)\b/gi)) {
    tokens.add(`name:${normalize(match[0])}`)
  }
  // Acronyms cover currency codes and symbols; capitalized/name fragments cover entities.
  for (const match of text.matchAll(/\b(?:[A-Z][A-Za-z0-9₮]*|[a-z]+[A-Z][A-Za-z0-9]*)\b/g)) {
    const word = normalize(match[0])
    if (!commonCapitals.has(word) && !tokenCommonWords.has(word)) tokens.add(`name:${word}`)
  }
  return { tokens, text, atoms }
}

export function loadBearingTokens(input: string): Set<string> {
  return tokenize(input).tokens
}

// Only grammatical connectors are free. Roles, directions, comparatives and
// qualifiers are content even when they also serve a grammatical purpose.
const connectors = new Set(
  `
  a an the this these those it its you your we our they their them he she
  is are was were be been being has have had do does did can could may might
  will would should of to in on at by for from with as and or but if then
  than so that which who whose when where how what into through per about
  against also however yet
`
    .trim()
    .split(/\s+/),
)

/** Deliberately small morphological rules, not synonyms or a linguistic library. */
export function contentStem(word: string): string {
  if (word.length <= 3) return word
  if (/ies$/.test(word)) return word.slice(0, -3) + 'y'
  if (/sses$/.test(word)) return word.slice(0, -2)
  if (/s$/.test(word) && !/(ss|us|is)$/.test(word)) word = word.slice(0, -1)
  if (/emption$/.test(word)) return word.replace(/emption$/, 'eem')
  if (/(ed|ing)$/.test(word)) {
    word = word.replace(/(ed|ing)$/, '')
    if (/([bdgmnprt])\1$/.test(word)) word = word.slice(0, -1)
  }
  return word.length > 4 ? word.replace(/e$/, '') : word
}

const qualifierMarkers = new Set([
  'if',
  'unless',
  'only',
  'except',
  'when',
  'while',
  'provided',
  'subject to',
  'for',
  'to',
  'by',
  'below',
  'above',
  'under',
  'over',
  'within',
  'after',
  'before',
  'until',
  'from',
  'at least',
  'at most',
  'up to',
  'no more than',
  'no less than',
])
const coordinators = new Set(['and', 'or', 'nor', 'either', 'both', 'but'])
type Unit = {
  value: string
  clause: number
  scoped: boolean
  group: number
  mandatory: boolean
  coordinator: boolean
}
function contentUnits(input: string): Unit[] {
  const { text, atoms } = tokenize(input)
  const units: Unit[] = []
  let clause = 0
  let group = 0
  let mandatory = false
  const parts =
    normalize(text).match(
      /\uE000\d+\uE001|\b(?:no more than|no less than|at least|at most|subject to|limited to|up to)\b|[\p{L}\p{N}]+(?:'[\p{L}]+)?|[.;:!?(),]/gu,
    ) ?? []
  for (const part of parts) {
    if (/^[.;:!?(),]$/.test(part)) {
      clause++
      if (/^[.;,!?]$/.test(part)) {
        group++
        mandatory = false
      }
      continue
    }
    if (qualifierMarkers.has(part)) mandatory = true
    const coordinator = coordinators.has(part)
    if (connectors.has(part) && !qualifierMarkers.has(part) && !coordinator) continue
    const value = part.startsWith('\uE000') ? atoms[Number(part.slice(1, -1))] : contentStem(part)
    units.push({
      value,
      clause,
      scoped: negative.test(part) || limiter.test(part),
      group,
      mandatory: mandatory || part === 'both' || part === 'either',
      coordinator,
    })
  }
  return units
}

/** Greedy subsequence matching is sufficient; scope compatibility is part of
 * each match so repeated words cannot force a bad choice of source occurrence. */
export function orderChecks(plain: string, source: string): { order: boolean; scope: boolean } {
  const statement = contentUnits(plain)
  const original = contentUnits(source)
  const next = (units: Unit[], index: number) => {
    const following = units[index + 1]
    return following?.clause === units[index].clause ? following.value : null
  }
  const matches = (scoped: boolean) => {
    let cursor = 0
    return statement.every((unit, index) => {
      while (cursor < original.length) {
        const candidate = cursor++
        if (
          original[candidate].value === unit.value &&
          (!scoped || !unit.scoped || next(statement, index) === next(original, candidate))
        )
          return true
      }
      return false
    })
  }
  const order = matches(false)
  const scopesExist = statement.every(
    (unit, index) =>
      !unit.scoped ||
      original.some(
        (candidate, sourceIndex) =>
          candidate.value === unit.value && next(statement, index) === next(original, sourceIndex),
      ),
  )
  return { order, scope: scopesExist && (!order || matches(true)) }
}

/** Match whole source clauses or omit them. Within a kept clause every qualifier
 * unit is required. Skipping a coordinator after kept content closes that clause:
 * subsequent content cannot silently reconnect across the missing coordinator.
 * Track all reachable positions, so repeated words can use a later valid clause
 * without borrowing its qualifier to excuse an incomplete earlier occurrence. */
export function qualifierCheck(plain: string, source: string): boolean {
  const statement = contentUnits(plain)
  const groups = new Map<number, Unit[]>()
  for (const unit of contentUnits(source)) {
    const group = groups.get(unit.group) ?? []
    group.push(unit)
    groups.set(unit.group, group)
  }
  let reachable = new Set([0])
  for (const group of groups.values()) {
    let unused = new Set(reachable)
    let open = new Set<number>()
    let closed = new Set<number>()
    for (const unit of group) {
      const nextOpen = new Set<number>()
      for (const position of [...unused, ...open]) {
        if (statement[position]?.value === unit.value) nextOpen.add(position + 1)
      }
      if (unit.mandatory) {
        // A partially retained qualifier cannot finish this clause.
        unused = new Set()
        closed = new Set()
      } else if (unit.coordinator) {
        closed = new Set([...closed, ...open])
      } else {
        for (const position of open) nextOpen.add(position)
      }
      open = nextOpen
    }
    // Previous positions survive only by dropping the entire source clause.
    reachable = new Set([...reachable, ...open, ...closed])
  }
  return reachable.has(statement.length)
}

const negative =
  /\b(?:not|no|cannot|never|without|neither|nor|non|can't|won't|doesn't|isn't|aren't|don't)\b/i
const limiter =
  /\b(?:only|except|unless|exclud\w*|restrict\w*|subject to|must|required|at least|at most|minimum|maximum|solely|limited to)\b/i
export function polarityCheck(plain: string, values: string): boolean {
  return [negative, limiter].every(
    (pattern) => pattern.test(normalize(plain)) === pattern.test(normalize(values)),
  )
}

const forbidden =
  /\b(?:guarantee(?:d|s)?|risk[ -]?free|safe(?:ty|ly)?|insur(?:ed|ance)|protect(?:ed|ion)|always|instant(?:ly|aneous(?:ly)?)?|any[ -]?time|no risk|can(?:not|'t) lose|FDIC(?:[ -]insured)?|backed[ -](?:1\s*(?::|\/|-|to)\s*1|one[ -]to[ -]one)|you should|good investment|recommend(?:ed|ation|s|ing)?)\b/gi
export function forbiddenCheck(plain: string, values: string): boolean {
  const source = normalize(values)
  return [...normalize(plain).matchAll(forbidden)].every((match) =>
    new RegExp(`\\b${escape(match[0])}\\b`, 'i').test(source),
  )
}

export function statusCheck(plain: string, status: Field['status'], refs: Field[]): boolean {
  if (refs.some((field) => field.status !== status)) return false
  const text = normalize(plain)
  if (status === 'unknown') {
    // A marker appended to an invented fact is not an uncertainty disclosure.
    return /^(?:(?:this|the) (?:field|information) is )?(?:unknown|unclear|not stated|not documented|not established)(?: in (?:the )?(?:documents|sources))?[.!]?$/.test(
      text,
    )
  }
  if (status === 'conflicting') {
    // Conflict sides are unstructured prose. Require the whole value until a reviewed
    // side schema exists; a token subset alone cannot prove that both sides survived.
    return (
      /\b(?:conflicting|sources disagree|documents disagree|unclear)\b/.test(text) &&
      refs.every((field) => !!field.value && text.includes(normalize(field.value)))
    )
  }
  return true
}

export function checkFaithful(plain: string, status: Field['status'], refs: Field[]): Check[] {
  const failed: Check[] = []
  const values = refs.map((field) => field.value ?? '').join('; ')
  if (!statusCheck(plain, status, refs)) failed.push('status')
  const sourceTokens = loadBearingTokens(values)
  if ([...loadBearingTokens(plain)].some((token) => !sourceTokens.has(token))) failed.push('tokens')
  // Fixed status phrases are allowed only by the status lock, never as a general vocabulary.
  if (status !== 'unknown') {
    const wording =
      status === 'conflicting'
        ? plain.replace(
            /^(?:the )?(?:documents disagree|sources disagree|conflicting|unclear)[.:,]?\s*/i,
            '',
          )
        : plain
    const ordered = orderChecks(wording, values)
    if (!ordered.order) failed.push('order')
    if (!ordered.scope) failed.push('scope')
    if (!qualifierCheck(wording, values)) failed.push('qualifiers')
  }
  // Unknown has no value; its fixed status wording is exempt from lexical polarity.
  if (status !== 'unknown' && !polarityCheck(plain, values)) failed.push('polarity')
  if (!forbiddenCheck(plain, values)) failed.push('forbidden')
  return failed
}
