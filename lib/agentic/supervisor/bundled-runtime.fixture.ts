// Offline deployment harness. Bundled by bundled-runtime.test.ts; no network or signing.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { serverlessRun } from './serverless'
import { runOnce } from './run'
import { OpsStore } from '../ops/store'
import { cycle as appraisal } from '../appraisal/cycle'
import { cycle as ops } from '../ops/cycle'
import { normalize } from './adapters'
import { hostedScanCache } from './servicing-in-process'
import { checkpointSchema, scanEvents } from '../servicing/scan'
import { servicingResult } from '../servicing/service'
import { snapshot as appraisalSnapshot } from '@/evals/agentic/appraisal/fixtures'
import { snapshot as opsSnapshot, policy as opsPolicy } from '@/evals/agentic/ops/fixtures'
import { fixture as report } from '@/evals/agentic/servicing/fixtures'
import { policy as appraisalPolicy } from '../appraisal/policy'
import { policyFor } from '../ops/policy'
import { configuredTrust } from '../appraisal/configured-read'
import type { PublicClient } from 'viem'

export async function verify() {
  const scratch = process.env.T51_SCRATCH!
  // All application fs I/O must stay in absolute invocation scratch. Module loading has
  // already happened; a future repo-relative config/artifact read fails even if it exists.
  for (const method of ['readFile','readdir','open','mkdir','writeFile','rename','unlink'] as const) {
    const original = fs[method].bind(fs) as (...args: unknown[]) => Promise<unknown>
    Object.assign(fs, {[method]: async (...args: unknown[]) => {
      for (const value of method === 'rename' ? args.slice(0,2) : args.slice(0,1)) {
        assert.equal(typeof value, 'string')
        const path = value as string
        assert.ok(isAbsolute(path) && !relative(scratch,path).startsWith('..'), `non-scratch fs: ${method}`)
      }
      return original(...args)
    }})
  }
  globalThis.fetch = async () => {throw Error('offline_only')}
  assert.ok(appraisalPolicy.assetId)
  assert.ok(configuredTrust(appraisalSnapshot().engine).expectedQuote)
  assert.ok(policyFor(opsSnapshot.chainId, opsSnapshot.engine))
  const store = new OpsStore(scratch)
  const result = await serverlessRun({AGENTIC_RUNNER_ENABLED:'true',AGENTIC_STORE:'supabase'}, {
    store:()=>store,
    run: async (entries, options) => runOnce(entries, {...options, root:scratch}, {store,
      runner:async (entry, skill) => {
        if (skill === 'appraisal') {
          const s = appraisalSnapshot()
          return normalize(entry, skill, await appraisal({chainId:entry.chainId,engine:s.engine,store},
            {snapshot:s,client:{} as PublicClient}))
        }
        if (skill === 'ops') {
          // Real policy/decision/store path; out-of-band fixture cannot simulate or send.
          const s = {...opsSnapshot,spotQuote:'1'}
          return normalize(entry,skill,await ops({chainId:s.chainId,engine:s.engine as `0x${string}`,store},
            {snapshot:s,policy:opsPolicy,client:{} as PublicClient}))
        }
        if (skill === 'servicing') {
          const cache = hostedScanCache(store,entry.id)
          const client = {getBlock:async()=>({hash:'canonical'}),getContractEvents:async()=>[]} as unknown as PublicClient
          await scanEvents(client,entry,0n,2001n,undefined,cache)
          assert.equal(checkpointSchema.parse(await cache.load()).through,'2001')
          return servicingResult(entry,{...report(),entry:entry.id,engine:entry.address,chainId:entry.chainId})
        }
        return {conditions:[],complete:true,decisions:0,automatic:0,evidence:{}}
      },
    }),
  })
  assert.equal(result.ran,true)
  const rows=await store.entries()
  assert.ok(rows.some(r=>r.kind==='servicing_checkpoint'))
  const skills=rows.filter(r=>r.kind==='supervisor_skill')
  assert.equal(skills.length,10)
  assert.ok(skills.every(r=>r.status==='ok'))
  assert.ok(rows.some(r=>r.kind==='inbox' && (r.item as {operatorStep?:unknown}).operatorStep))
}
