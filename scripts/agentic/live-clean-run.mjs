// Three real, read-only CLI passes. No execution, model provider or broadcast option.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
if (process.argv.length > 2) throw Error('no_arguments_supported')
await mkdir('tmp', {recursive:true})
const root = await mkdtemp(resolve('tmp/t41-clean-'))
const env = {...process.env, BASE_SEPOLIA_RPC_URL:'https://base-sepolia-rpc.publicnode.com', BASE_RPC_URL:'https://base-rpc.publicnode.com', AGENTIC_MONITOR_TENANT_ID:''}
const cli = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
  ['--import','tsx','scripts/agentic-supervisor.ts',...args,'--state-dir',root],
  {env,timeout:600000,maxBuffer:32*1024*1024})).stdout)
const runs = []
for (let pass = 1; pass <= 3; pass++) {
  const run = await cli('--once','--refresh')
  const report = await cli('--report')
  const inbox = report.inbox.filter(i => ['open','acknowledged'].includes(i.state))
  const skills = (await readFile(`${root}/cycles.jsonl`,'utf8')).trim().split('\n').map(line=>JSON.parse(line)).filter(e=>e.kind==='supervisor_skill' && e.runId===run.id)
  runs.push({pass,run,skills,inbox,byAudience:Object.groupBy(inbox,i=>i.audience)})
  console.log(`Pass ${pass}: ${inbox.length} active inbox items`)
}
const clean = runs.every(r => !r.inbox.some(i => i.key.startsWith('skill-error:') || (i.audience === 'engineer' && i.type === 'escalation')))
const date = new Date().toISOString().slice(0,10)
const file = `docs/agentic/golive/clean-run-${date}`
await mkdir('docs/agentic/golive',{recursive:true})
await writeFile(`${file}.json`,JSON.stringify({date,stateDir:root,clean,runs},null,2)+'\n')
await writeFile(`${file}.md`, `# Live read-only clean run — ${date}\n\nAcceptance: ${clean ? 'PASS' : 'FAIL'}. Three forced refreshes from empty state; no transaction sends.\n\n` + runs.map(r=>`## Pass ${r.pass}\n\n` + Object.entries(r.byAudience).map(([audience,items])=>`### ${audience}\n\n`+items.map(i=>`- **${i.scope} / ${i.key}** (${i.type}): ${i.title}`).join('\n')).join('\n\n')).join('\n\n')+'\n')
console.log(`${file}: ${clean ? 'PASS' : 'FAIL'}`)
if (!clean) process.exitCode = 1
