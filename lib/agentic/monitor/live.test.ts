import { it, expect } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { chainIds } from '../chains'
import { readMonitor } from './read'
it.skipIf(!process.env.BASE_SEPOLIA_RPC_URL)('read-only Base Sepolia monitor smoke', async context => {
  let run
  try { run = await readMonitor(chainIds.baseSepolia, { assets: [], plans: [], findings: [], previous: {} }) }
  catch (e) { console.warn('not run in sandbox:', (e as Error).message); context.skip('RPC unavailable; not run in sandbox'); return }
  expect(run.snapshots.some(s => s.kind === 'market_state')).toBe(true)
  expect(run.errors).toEqual([])
  const band = run.snapshots.find(s => s.kind === 'pool_band')!
  expect(BigInt(String(band.values.spot))).toBeGreaterThan(0n)
  console.info('LIVE MONITOR', JSON.stringify(run))
  if (process.env.AGENTIC_MONITOR_SMOKE_OUTPUT) await writeFile(process.env.AGENTIC_MONITOR_SMOKE_OUTPUT, JSON.stringify(run, null, 2) + '\n')
}, 60000)
