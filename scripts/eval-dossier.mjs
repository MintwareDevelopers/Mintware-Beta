#!/usr/bin/env node
import { tsImport } from 'tsx/esm/api'
const { unavailableEvalInputs } = await tsImport('../lib/agentic/source-cache.ts', import.meta.url)
const missing = await unavailableEvalInputs()
if (missing.length) { console.warn(`SKIP: ${missing.length} source cache files or private development keys missing. Run node scripts/agentic/fetch-sources.mjs for sources; development answer keys are not distributed. Eval not run.`); process.exit(0) }
import { writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
const args=process.argv.slice(2)
let mode='fixture', recordedDir, selected=false
for(let i=0;i<args.length;i++) {
  const arg=args[i]
  if(['--live','--fixture','--recorded'].includes(arg)) {
    if(selected)throw Error('Choose one mode')
    selected=true;mode=arg.slice(2)
    if(mode==='recorded') {
      const dir=args[++i]
      if(!dir || dir.startsWith('--'))throw Error('--recorded requires a directory')
      recordedDir=resolve(dir)
    }
  } else if(!['--owner-approved','--write-report'].includes(arg))throw Error('Unknown argument')
}
if(mode==='live'&&(!args.includes('--owner-approved')||process.env.CI))throw Error('Live eval requires separate owner approval; never run in CI.')
if(mode!=='live') {
  // Offline modes never instantiate the live SDK provider; reject accidental fetches.
  globalThis.fetch=async()=>{throw Error('network_forbidden_in_offline_eval')}
}
console.log(mode==='live'?'LIVE: corpus + 1 cache-check request; estimated $1–$4, fallback usage can increase this.':`${mode.toUpperCase()}: offline responses, $0 API replay spend.`)
const {evaluate}=await tsImport('../evals/agentic/dossier/evaluate.ts',import.meta.url)
const report=await evaluate(mode,args.includes('--owner-approved'),recordedDir)
console.log(JSON.stringify({...report,assets:report.assets.map(({output,...a})=>a)},null,2))
if(args.includes('--write-report'))await writeFile(mode==='recorded'?join(recordedDir,'_report.json'):new URL(`../docs/agentic/dossier-${mode}-eval.json`,import.meta.url),JSON.stringify(report,null,2)+'\n')
if(report.passed!==report.cases || (mode==='live'&&!report.secondRunCacheHit))process.exitCode=1
