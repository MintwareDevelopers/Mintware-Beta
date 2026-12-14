import { parseArgs } from 'node:util'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { loadFixture } from '../lib/agentic/onboarding/fixtures'
import { buildOnboarding } from '../lib/agentic/onboarding/build'
import { AnswerSchema } from '../lib/agentic/onboarding/types'
import { testFork } from '../lib/agentic/onboarding/fork'
import { OnboardingStore } from '../lib/agentic/onboarding/store'
const { values } = parseArgs({ options: { asset: { type: 'string' }, answers: { type: 'string' }, fork: { type: 'boolean', default: false } }, strict: true })
if (!values.asset) throw Error('Usage: pnpm exec tsx scripts/agentic-onboard.ts --asset paxg|synthetic-land-note|synthetic-wrapper|martelinvest|lookalike-gold [--answers file] [--fork]')
const answers = values.answers ? AnswerSchema.array().parse(JSON.parse(await readFile(values.answers, 'utf8'))) : undefined
const { intake, evidence } = await loadFixture(values.asset, answers)
const p = await buildOnboarding(intake, evidence, values.fork ? proposal => testFork(proposal, evidence) : undefined)
await new OnboardingStore().save(p, { intake, evidence })
await mkdir('tmp/agentic-onboarding', { recursive: true })
const path = `tmp/agentic-onboarding/${intake.assetId}.json`
await writeFile(path, JSON.stringify(p, null, 2) + '\n')
console.log(JSON.stringify({ asset: p.assetId, template: p.template, status: p.status,
  counts: Object.fromEntries(['auto','ask','escalate'].map(outcome => [outcome, p.routing.filter(r => r.outcome === outcome).length])),
  questions: p.questions, questionNotice: p.questionNotice, operationsTasks: p.operationsTasks, escalations: p.escalations, fork: p.forkTest, path, fixture: true, costMicrousd: 0 }, null, 2))
