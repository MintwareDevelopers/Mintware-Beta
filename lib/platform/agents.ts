// The one list of agents. Each agent is a governed unit: what it does, what it may never do, who owns it, how much
// room it has, which prompt versions it runs and where its test cases live, and the numbers that decide when it
// gets more room or is pulled back. The console roster, the OS page and the governance test all read this list;
// adding an agent anywhere else is a test failure (lib/platform/agents.test.ts).
import { PROMPT_VERSION as DOSSIER_PROMPT } from '@/lib/agentic/prompts/dossier'
import { FACTS_PROMPT_VERSION } from '@/lib/agentic/prompts/facts'
import { COMPOSER_PROMPT_VERSION, PROMPT_VERSION as JOURNEY_PROMPT } from '@/lib/agentic/prompts/journey'

/** Owners are roles, not people. Until someone is hired into a role, the founder holds it. */
export const OWNER_ROLES = ['Operations lead', 'Issuer lead', 'Investor lead', 'Risk lead'] as const
export type OwnerRole = (typeof OWNER_ROLES)[number]

/** How much room an agent has. watch: reads and reports. prepare: drafts steps a person approves.
 *  act: does it itself, inside hard limits (answers from records, or anyone-allowed upkeep). */
export const MODES = ['watch', 'prepare', 'act'] as const
export type Mode = (typeof MODES)[number]

/** When to give an agent more room, and when to pull it back. Rates are corrections per reviewed run. */
export type Gates = {
  expand: { minWeeks: number; minRuns: number; maxCorrectionRate: number }
  pullBack: { correctionRateAbove: number }
}
export const DEFAULT_GATES: Gates = { expand: { minWeeks: 4, minRuns: 20, maxCorrectionRate: 0.05 }, pullBack: { correctionRateAbove: 0.2 } }

export type Agent = {
  id: string
  name: string
  /** What it does, in plain words for the OS page. */
  plain: string
  /** The hard limit, in operator words for the console. */
  limit: string
  /** The skills whose runs belong to this agent. */
  skills: readonly string[]
  owner: OwnerRole
  mode: Mode
  /** Prompt versions it runs, when it uses a model. Model calls are recorded results only; nothing calls live. */
  prompts: readonly string[]
  /** Where its recorded test cases live (repo paths). CI reruns them on every change. */
  evals: readonly string[]
  gates: Gates
}

export const AGENTS = [
  { id: 'intake', name: 'Intake', owner: 'Issuer lead', mode: 'prepare', skills: ['intake', 'facts', 'onboarding'],
    plain: 'Reads an issuer’s documents and fills in facts it can cite. A person reviews them.',
    limit: 'Cited source facts only; conflicting identity blocks review. No publication authority.',
    prompts: [DOSSIER_PROMPT, FACTS_PROMPT_VERSION], evals: ['evals/agentic/dossier', 'evals/agentic/facts', 'evals/agentic/onboarding'], gates: DEFAULT_GATES },
  { id: 'wrap', name: 'Wrap screen', owner: 'Issuer lead', mode: 'prepare', skills: ['wrap', 'onboarding'],
    plain: 'Checks a wrapped asset’s holding and exit terms, and prepares a package for sign-off.',
    limit: 'Verified holding, custody and redemption terms; package preparation only. Human sign-off required.',
    prompts: [], evals: ['evals/agentic/onboarding', 'evals/agentic/nav'], gates: DEFAULT_GATES },
  { id: 'ops', name: 'Engine operations', owner: 'Operations lead', mode: 'prepare', skills: ['ops', 'appraisal'],
    plain: 'Watches each market’s idle money and prices, and prepares steps. A person approves before anything is sent.',
    limit: 'Engine-specific policy and simulation required; console cannot execute or sign.',
    prompts: [], evals: ['evals/agentic/ops', 'evals/agentic/appraisal'], gates: DEFAULT_GATES },
  { id: 'monitor', name: 'Monitoring', owner: 'Operations lead', mode: 'watch', skills: ['monitor'],
    plain: 'Checks prices and pool depth. It flags problems; it can’t fix them or move money.',
    limit: 'Read and route findings only; acknowledgement never clears a blocker.',
    prompts: [], evals: ['evals/agentic/monitor', 'evals/agentic/supervisor'], gates: DEFAULT_GATES },
  { id: 'journey', name: 'Investor journey', owner: 'Investor lead', mode: 'prepare', skills: ['journey'],
    plain: 'Prepares exact amounts for someone putting money in. They sign it themselves.',
    limit: 'Exact amount and slippage plan; investor signs. Blocking monitor findings stop preparation.',
    prompts: [JOURNEY_PROMPT, COMPOSER_PROMPT_VERSION], evals: ['evals/agentic/journey', 'evals/agentic/explain'], gates: DEFAULT_GATES },
  { id: 'servicing', name: 'Servicing', owner: 'Investor lead', mode: 'act', skills: ['servicing'],
    plain: 'Answers questions from stored records. Anything it can’t answer goes to a person.',
    limit: 'Answers from stored evidence; unresolved questions route to a person.',
    prompts: [], evals: ['evals/agentic/servicing', 'evals/agentic/capital'], gates: DEFAULT_GATES },
  { id: 'credit', name: 'Credit health', owner: 'Risk lead', mode: 'watch', skills: ['credit'],
    plain: 'Watches credit health and raises problems. It can’t lend or decide credit.',
    limit: 'Read-only monitoring and escalation; no credit or underwriting authority.',
    prompts: [], evals: ['evals/agentic/credit'], gates: DEFAULT_GATES },
  { id: 'cards', name: 'Card buffers', owner: 'Operations lead', mode: 'prepare', skills: ['cardops'],
    plain: 'Sizes card spending balances and plans top-ups within limits. It runs on test fixtures only.',
    limit: 'Buffer sizing and refill plans within policy; sends only on a local fork, never to a live network.',
    prompts: [], evals: ['evals/agentic/cardops'], gates: DEFAULT_GATES },
  { id: 'deadlines', name: 'Deadlines', owner: 'Operations lead', mode: 'act', skills: ['deadlines'],
    plain: 'Watches each product’s dates and says who has to act and when. When switched on, the keeper does the steps anyone may take.',
    limit: 'Reads product dates from the contract and routes who must act; the keeper sends only anyone-allowed steps, on testnet, within daily limits.',
    prompts: [], evals: ['lib/platform/platform.test.ts', 'lib/platform/keeper.test.ts', 'lib/platform/issuer.test.ts'], gates: DEFAULT_GATES },
] as const satisfies readonly Agent[]

export type AgentId = (typeof AGENTS)[number]['id']
export const agent = (id: string): Agent | undefined => (AGENTS as readonly Agent[]).find((a) => a.id === id)

export type GateStatus = 'not_measured' | 'not_enough_data' | 'hold' | 'ready_to_expand' | 'pull_back'

/** Where an agent stands against its gates, from its reviewed runs and corrections over `weeks` weeks.
 *  Agents without reviewed runs are not measured: no denominator, not a zero rate. Never changes a mode by itself. */
export function gateStatus(a: Pick<Agent, 'gates'>, m: { weeks: number; reviewed: number; corrections: number }): GateStatus {
  if (m.reviewed <= 0) return 'not_measured'
  const rate = m.corrections / m.reviewed
  if (rate > a.gates.pullBack.correctionRateAbove) return 'pull_back'
  if (m.weeks < a.gates.expand.minWeeks || m.reviewed < a.gates.expand.minRuns) return 'not_enough_data'
  return rate <= a.gates.expand.maxCorrectionRate ? 'ready_to_expand' : 'hold'
}
