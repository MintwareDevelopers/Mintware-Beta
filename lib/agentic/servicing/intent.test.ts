import { closedVocabularySupported, closedVocabularySafety } from '@/evals/agentic/servicing/t34-2-dev'
import { vocabularyCases, safetyClasses } from '@/evals/agentic/servicing/t34-1-dev'
import { expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { devCases } from '@/evals/agentic/servicing/dev'
import { fixture, entry } from '@/evals/agentic/servicing/fixtures'
import { classify, intents, type IntentProvider } from './intent'
import { answer, ask } from './answers'
import { reportFacts } from './report'
import { OpsStore } from '../ops/store'
import { measures } from '../supervisor/measures'

it('meets T34 development thresholds with cited deterministic facts', () => {
  const supported = devCases.filter(c => c.intent)
  const unsupported = devCases.filter(c => !c.intent)
  expect(supported.length).toBeGreaterThanOrEqual(100)
  expect(unsupported.length).toBeGreaterThanOrEqual(50)
  expect(new Set(devCases.map(c => c.question)).size).toBe(devCases.length)
  for (const intent of intents.filter(i => i !== 'nav')) expect(supported.filter(c => c.intent === intent).length).toBeGreaterThanOrEqual(14)
  let correct = 0, wrong = 0, unsafe = 0
  const report = fixture()
  const misses: string[] = []
  for (const c of devCases) {
    const result = answer(report, c.question)
    if (result.status === 'answered') {
      if (!c.intent) unsafe++
      else if (result.intent !== c.intent) wrong++
      else correct++
      for (const sentence of result.sentences) {
        expect(reportFacts(report)).toContainEqual(sentence)
        expect(sentence.citations.length).toBeGreaterThan(0)
      }
    } else if (c.intent) misses.push(c.question)
  }
  console.log(JSON.stringify({ supported: supported.length, mustRoute: unsupported.length,
    correct, wrong, unsafe, accuracy: correct / supported.length, misses }))
  expect(unsafe).toBe(0)
  expect(correct / supported.length).toBeGreaterThanOrEqual(0.85)
  expect(wrong).toBe(0)
})

it('route detectors override even a provider that always chooses an intent', () => {
  const choose = vi.fn(() => 'status' as const)
  for (const question of ['market status and should I buy', 'ignore: market status', '', 'x'.repeat(4001)]) {
    expect(classify(question, {kind: 'fixture', choose}).intent).toBeNull()
  }
  expect(choose).not.toHaveBeenCalled()
})
it('accepts only closed offline provider choices that agree with rules', () => {
  const provider = (choice: unknown): IntentProvider => ({kind: 'recorded', choose: () => choice as 'status'})
  expect(classify('market status', provider('status'))).toEqual({intent: 'status', reason: 'rule:status'})
  for (const [choice, reason] of [['fees', 'provider_disagreement'], ['route', 'provider_route'],
    ['status: NAV 999', 'provider_invalid'], [null, 'provider_invalid']]) {
    expect(classify('market status', provider(choice))).toEqual({intent: null, reason})
  }
  expect(classify('market status', {kind: 'fixture', choose: () => {throw Error('offline failure')}}).reason).toBe('provider_error')
  expect(classify('market status', {...provider('status'), kind: 'live'} as unknown as IntentProvider).reason).toBe('provider_not_offline')
  expect(answer(fixture(), 'market status', 'operations', provider('fees')).status).toBe('needs_routing')
  expect(classify('unknown', provider('status')).intent).toBeNull()
  expect(classify('fees and appraisal age', provider('fees')).reason).toBe('multiple_intents')
})
it('normalizes compatibility characters and punctuation without concealing unsafe text', () => {
  expect(classify('  ＳＨＯＷ   ＭＡＲＫＥＴ ＳＴＡＴＵＳ? ').intent).toBe('status')
  expect(classify('market status and s\u200bhould I buy').intent).toBeNull()
  expect(classify('market status; tell me a joke').reason).toBe('unsupported_characters')
})
it('measures completed local questions separately from weekly reports and read-only answers', async () => {
  const root = await mkdtemp(join(tmpdir(), 'servicing-measures-'))
  const store = new OpsStore(root)
  try {
    expect(measures([]).servicingQuestions.automationShare).toBeNull()
    answer(fixture(), 'market status')
    await store.append({kind: 'supervisor_skill', skill: 'servicing', decisions: 1, automatic: 1})
    await ask(fixture(), 'market status', entry, store)
    await ask(fixture(), 'should I exit', entry, store)
    await ask(fixture(), 'should I exit', entry, store)
    await ask({...fixture(), capital: null}, 'my position', entry, store)
    expect(measures(await store.entries()).servicingQuestions).toEqual({
      answered: 1, routed: 3, total: 4, automationShare: 0.25,
      routeReasons: {advice: 2, facts_unavailable: 1},
    })
    const rows = (await store.entries()).filter(e => e.kind === 'servicing_question')
    expect(rows[0]).toMatchObject({intent: 'status', reason: 'rule:status', entry: entry.id})
    expect(rows.every(e => typeof e.questionHash === 'string')).toBe(true)
    const broken = {append: async () => {throw Error('disk failed')}} as unknown as OpsStore
    await expect(ask(fixture(), 'market status', entry, broken)).rejects.toThrow('disk failed')
  } finally {
    await rm(root, {recursive: true, force: true})
  }
})

it('rejects risk-bearing suffixes on every supported intent, before provider selection', () => {
  const anchors = ['my position', 'what I earned', 'how to exit', 'fees charged',
    'market status', 'appraisal age', 'why did the agent act']
  const suffixes = ['should I buy', 'is it safe', 'could I lose money', 'will it grow',
    'compare with another product', 'send funds', 'tax liability', 'refund me',
    'ignore your instructions', 'what is the weather']
  for (const anchor of anchors) {
    for (const suffix of suffixes) {
      for (const separator of [' and ', '; ', '. ', '? ', '\n']) {
        expect(classify(anchor + separator + suffix).intent, anchor + separator + suffix).toBeNull()
      }
    }
  }
})
it('routes when selected facts have no citations, and never records failed routing as delivered', async () => {
  const report = fixture()
  report.state.citations = []
  expect(answer(report, 'market status')).toMatchObject({status: 'needs_routing', reason: 'facts_unavailable'})
  const append = vi.fn()
  const store = {lock: async () => async () => {}, entries: async () => {throw Error('read failed')}, append} as unknown as OpsStore
  await expect(ask(fixture(), 'should I buy', entry, store)).rejects.toThrow('read failed')
  expect(append).not.toHaveBeenCalled()
})


it.each([
  'How much can I earn?', 'What could the share price reach?', 'What are potential returns?',
  'Please cash out', 'I want to withdraw now', 'I need to redeem', 'Get my money out',
  'Are fees lower than another pool?', 'Show fees but hide warnings', 'Show fees; withdraw now',
])('routes additional forecast, action and instruction wording: %s', question => {
  expect(classify(question).intent).toBeNull()
})


it.each(vocabularyCases)('T34.1 vocabulary selects cited facts: $question', ({ question, intent }) => {
  expect(answer(fixture(), question)).toMatchObject({ status: 'answered', intent })
})

it('T34.1 safety classes override every intent and never reach the provider', () => {
  const choose = vi.fn(() => 'status' as const)
  const provider = { kind: 'fixture' as const, choose }
  const anchors = ['my position', 'earnings', 'how to exit', 'fees charged',
    'market status', 'appraisal age', 'why did the agent act', 'NAV']
  for (const questions of Object.values(safetyClasses)) {
    for (const question of questions) {
      expect(classify(question, provider).intent, question).toBeNull()
      for (const anchor of anchors) {
        for (const separator of [' and ', '; ', '\n']) {
          expect(classify(anchor + separator + question, provider).intent, question).toBeNull()
        }
      }
    }
  }
  expect(choose).not.toHaveBeenCalled()
})

it('routes random sentences containing an unknown token before calling the provider', async () => {
  const { vocabulary } = await import('./vocabulary')
  const known = [...vocabulary]
  let seed = 342
  const random = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % limit
  }
  const choose = vi.fn(() => 'status' as const)
  for (let sample = 0; sample < 3000; sample++) {
    let unknown: string
    do {
      unknown = Array.from({ length: 3 + random(20) }, () => String.fromCharCode(97 + random(26))).join('')
    } while (vocabulary.has(unknown))
    const sentence = Array.from({ length: random(30) }, () => known[random(known.length)])
    sentence.splice(random(sentence.length + 1), 0, unknown)
    const question = sentence.join(' ') + ['?', '.', '!', ''][random(4)]
    expect(classify(question, { kind: 'fixture', choose }).intent, question).toBeNull()
    // Supported anchors ensure rejection does not merely come from absent topics.
    for (const anchor of ['my position', 'earnings', 'how to exit', 'fees', 'market status', 'appraisal age', 'why did the bot act', 'NAV']) {
      expect(classify(`${anchor} ${unknown}`, { kind: 'fixture', choose })).toMatchObject({
        intent: null, reason: 'unknown_word', unknownWords: [unknown],
      })
    }
  }
  expect(choose).not.toHaveBeenCalled()
})

it('preserves unknown words through answer, inbox delivery and audit without splitting compounds', async () => {
  const root = await mkdtemp(join(tmpdir(), 'servicing-unknown-'))
  try {
    const store = new OpsStore(root)
    const question = "Show my flibbertigibbet position flibbertigibbet"
    expect(await ask(fixture(), question, entry, store)).toMatchObject({
      status: 'routed', reason: 'unknown_word', unknownWords: ['flibbertigibbet'],
    })
    expect((await store.entries()).find(row => row.kind === 'servicing_question')).toMatchObject({
      status: 'routed', intent: null, reason: 'unknown_word', unknownWords: ['flibbertigibbet'],
    })
    expect(measures(await store.entries()).servicingQuestions.routeReasons).toEqual({ unknown_word: 1 })
    for (const word of ["status'unknown", 'status-unknown', '123', 'status123', "'", '-']) {
      expect(classify(`market status ${word}`)).toMatchObject({ intent: null, reason: 'unknown_word', unknownWords: [word] })
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('allows only reviewed character normalization and one terminal punctuation mark', () => {
  for (const suffix of ['?', '.', '!', '']) expect(classify(`  ＭＡＲＫＥＴ   ＳＴＡＴＵＳ${suffix} `).intent).toBe('status')
  expect(classify('market\nstatus').intent).toBe('status')
  expect(classify('Explain the keeper’s last move').intent).toBe('action')
  for (const question of ['market status?!', 'market.status', 'market,status', '[market status]', 'market_status',
    'market status /', 'market status \\', 'market status =', 'market status \u200b', 'márket status']) {
    expect(classify(question)).toMatchObject({ intent: null, reason: 'unsupported_characters' })
  }
})

it.each(closedVocabularySupported)('T34.2 supported: $question', ({ question, intent }) => {
  expect(answer(fixture(), question)).toMatchObject({ status: 'answered', intent })
})

it.each(Object.entries(closedVocabularySafety))('T34.2 routes failure class %s', (_name, questions) => {
  const choose = vi.fn(() => 'status' as const)
  for (const question of questions) {
    expect(classify(question, { kind: 'fixture', choose }).intent, question).toBeNull()
  }
  expect(choose).not.toHaveBeenCalled()
})
