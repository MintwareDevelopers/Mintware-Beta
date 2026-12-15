import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve, join } from 'node:path'
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import deployments from '@/config/deployments.json'
import { wrappedMarketRecord, wrappedMarketAdmissions, wrappedMarketOperations, runWrappedMarketDaily } from './wrapped-market'
import { registry } from './supervisor/registry'

it('keeps pending deployment out of agents and makes no RPC calls',async () => {
  expect(wrappedMarketRecord()).toBeNull()
  expect(wrappedMarketAdmissions).toEqual([])
  expect(wrappedMarketOperations).toEqual([])
  expect(registry.some(e => e.id === 'wrapped-market')).toBe(false)
  expect(await runWrappedMarketDaily({} as never)).toEqual({status:'pending-broadcast',reports:[]})
  expect(() => wrappedMarketRecord({...deployments.testnet['base-sepolia'].MintwareWrappedMarket,status:'testnet'})).toThrow()
})
it('refuses pending T57 even with an ambient wrapper override and defaults to simulation',async () => {
  const run = promisify(execFile)
  // T57 is live in the real record (2026-12-15), so exercise the pending guard on a copied script whose
  // root holds a pending fixture. The script itself still accepts no record or address override.
  const root = await mkdtemp(join(tmpdir(), 'mw-t60-guard-'))
  try {
    await mkdir(join(root, 'scripts/agentic'), {recursive: true}); await mkdir(join(root, 'config'), {recursive: true})
    const file = join(root, 'scripts/agentic/deploy-wrapped-market.sh')
    await copyFile(resolve('scripts/agentic/deploy-wrapped-market.sh'), file)
    const live = deployments.testnet['base-sepolia'].MintwareTestRwaWrapper
    await writeFile(join(root, 'config/deployments.json'), JSON.stringify({testnet:{'base-sepolia':{MintwareTestRwaWrapper:{...live, address:null, status:'pending-broadcast'}}}}))
    const env = {NODE_ENV:'test' as const,PATH:process.env.PATH,HOME:process.env.HOME,WRAPPED_MARKET_WRAPPER:`0x${'1'.repeat(40)}`}
    await expect(run('bash',[file],{env})).rejects.toThrow('pending-broadcast')
    await expect(run('bash',[file,'--broadcast'],{env})).rejects.toThrow('pending-broadcast')
    await expect(run('bash',[file,'--oops'],{env})).rejects.toThrow('Usage:')
    await expect(run('bash',['-c','source "$1"; confirm_wrapped_market_broadcast <<< "BROADCAST BASE SEPOLIA"','_',file],{env})).rejects.toThrow('Confirmation mismatch')
    await run('bash',['-c','source "$1"; confirm_wrapped_market_broadcast <<< "BROADCAST BASE SEPOLIA WRAPPED MARKET"','_',file],{env})
  } finally { await rm(root, {recursive: true, force: true}) }
})
