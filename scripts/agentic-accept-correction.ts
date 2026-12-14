#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { mkdir, open, readFile } from 'node:fs/promises'
import { CandidateSchema, readCandidates } from '../lib/agentic/console/corrections'
import { OpsStore } from '../lib/agentic/ops/store'

const { values } = parseArgs({ options: { accept: { type: 'string' } }, strict: true })
if (!values.accept || !/^[a-f0-9]{64}$/.test(values.accept)) throw Error('Usage: node --import tsx scripts/agentic-accept-correction.ts --accept <candidate-id>')
const candidate = (await readCandidates()).find(c => c.id === values.accept)
if (!candidate) throw Error('candidate_not_found')
// Fixed suite allowlist; no candidate-controlled paths. This explicit local operator command
// is the only writer of accepted eval cases. Agent tools and pages cannot invoke it.
const root = `evals/agentic/${candidate.suite}`
await mkdir(root, { recursive: true })
const unlock = await new OpsStore('tmp/agentic-console-corrections').lock('accept')
try {
  const path = `${root}/reviewer-cases.jsonl`
  const existing = await readFile(path, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e })
  const cases = existing.trim().split('\n').filter(Boolean).map(line => CandidateSchema.parse(JSON.parse(line)))
  if (!cases.some(c => c.id === candidate.id)) {
    const file = await open(path, 'a', 0o600)
    try { await file.write(JSON.stringify(candidate) + '\n'); await file.sync() } finally { await file.close() }
  }
  console.log(`Accepted ${candidate.id} into ${path}; review and commit this eval case explicitly.`)
} finally { await unlock() }
