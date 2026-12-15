import { it, expect } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { resolve } from 'node:path'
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
  const file = resolve('scripts/agentic/deploy-wrapped-market.sh')
  const env = {NODE_ENV:'test' as const,PATH:process.env.PATH,HOME:process.env.HOME,WRAPPED_MARKET_WRAPPER:`0x${'1'.repeat(40)}`}
  await expect(run('bash',[file],{env})).rejects.toThrow('pending-broadcast')
  await expect(run('bash',[file,'--broadcast'],{env})).rejects.toThrow('pending-broadcast')
  await expect(run('bash',[file,'--oops'],{env})).rejects.toThrow('Usage:')
  await expect(run('bash',['-c','source "$1"; confirm_wrapped_market_broadcast <<< "BROADCAST BASE SEPOLIA"','_',file],{env})).rejects.toThrow('Confirmation mismatch')
  await run('bash',['-c','source "$1"; confirm_wrapped_market_broadcast <<< "BROADCAST BASE SEPOLIA WRAPPED MARKET"','_',file],{env})
})
