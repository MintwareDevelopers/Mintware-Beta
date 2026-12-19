// Governance: every agent is a governed unit. This fails CI when an agent is added, or a skill scheduled, without an
// owner, a mode, versioned prompts where it uses a model, recorded test cases, or numeric gates.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENTS, DEFAULT_GATES, MODES, OWNER_ROLES, gateStatus, type Agent } from './agents'
import { PRODUCT_KINDS } from './kinds'
import { skills as scheduledSkills } from '@/lib/agentic/supervisor/registry'

const ROOT = join(__dirname, '..', '..')
const all = AGENTS as readonly Agent[]

describe('every agent is governed', () => {
  it('has a unique id and an owner role from the fixed list', () => {
    expect(new Set(all.map((a) => a.id)).size).toBe(all.length)
    for (const a of all) expect(OWNER_ROLES, a.id).toContain(a.owner)
  })
  it('has a mode, plain wording and a hard limit', () => {
    for (const a of all) {
      expect(MODES, a.id).toContain(a.mode)
      expect(a.plain.length, a.id).toBeGreaterThan(20)
      expect(a.limit.length, a.id).toBeGreaterThan(20)
    }
  })
  it('has recorded test cases that exist in the repo', () => {
    for (const a of all) {
      expect(a.evals.length, a.id).toBeGreaterThan(0)
      for (const p of a.evals) expect(existsSync(join(ROOT, p)), `${a.id}: ${p}`).toBe(true)
    }
  })
  it('names a version for every prompt it runs', () => {
    for (const a of all) for (const v of a.prompts) expect(v, a.id).toMatch(/^[a-z-]+-v\d+$/)
  })
  it('has numeric gates, with pull-back above the expand ceiling', () => {
    for (const a of all) {
      const g = a.gates
      expect(g.expand.minWeeks, a.id).toBeGreaterThan(0)
      expect(g.expand.minRuns, a.id).toBeGreaterThan(0)
      expect(g.pullBack.correctionRateAbove, a.id).toBeGreaterThan(g.expand.maxCorrectionRate)
    }
  })
  it('owns every skill the supervisor schedules and every skill a product needs', () => {
    const owned = new Set(all.flatMap((a) => a.skills))
    for (const s of scheduledSkills) expect(owned.has(s), `scheduled skill ${s}`).toBe(true)
    for (const k of Object.values(PRODUCT_KINDS)) for (const s of k.skills) expect(owned.has(s), `${k.kind} skill ${s}`).toBe(true)
  })
  it('is the only list of agents: no other module declares a roster', () => {
    const roster = readFileSync(join(ROOT, 'lib/agentic/console/operations.ts'), 'utf8')
    expect(roster).not.toMatch(/export const agents = \[/)
    const os = readFileSync(join(ROOT, 'lib/agentic/os/model.ts'), 'utf8')
    expect(os).not.toMatch(/const PLAIN: Record/)
  })
})

describe('gates', () => {
  const a = { gates: DEFAULT_GATES }
  it('says nothing about an agent with no reviewed runs', () => {
    expect(gateStatus(a, { weeks: 10, reviewed: 0, corrections: 0 })).toBe('not_measured')
  })
  it('waits for enough weeks and runs before expanding', () => {
    expect(gateStatus(a, { weeks: 3, reviewed: 50, corrections: 0 })).toBe('not_enough_data')
    expect(gateStatus(a, { weeks: 4, reviewed: 19, corrections: 0 })).toBe('not_enough_data')
  })
  it('is ready to expand at or under 5% corrections, holds between 5% and 20%', () => {
    expect(gateStatus(a, { weeks: 4, reviewed: 20, corrections: 1 })).toBe('ready_to_expand')
    expect(gateStatus(a, { weeks: 4, reviewed: 20, corrections: 2 })).toBe('hold')
  })
  it('pulls back above 20% corrections, even early', () => {
    expect(gateStatus(a, { weeks: 1, reviewed: 5, corrections: 2 })).toBe('pull_back')
  })
})
