import { expect, it, vi } from 'vitest'
import { preflight } from '../../../scripts/agentic/golive-preflight'
import { command } from '../../../scripts/agentic/golive-support'
import { rpcClient } from '../ops/state'
vi.mock('../supervisor/run', () => ({runOnce: vi.fn(async () => ({}))}))
vi.mock('../ops/state', () => ({rpcClient: vi.fn(() => {throw Error('unexpected funding RPC')})}))
vi.mock('../appraisal/cycle', () => ({cycle: vi.fn(async () => ({outcomes:[{}],decisions:[{routing:'auto'}]}))}))
vi.mock('../../../scripts/agentic/governance', () => ({loadRoles: vi.fn(async () => ({identities:{}}))}))
vi.mock('../../../scripts/agentic/golive-support', () => ({
  BASE:'https://base-sepolia-rpc.publicnode.com', command:vi.fn(async()=>({ok:true,output:'mock governance'})),
  artifact:vi.fn(), requirements:vi.fn(), localInput:vi.fn(),
}))
it('skips launch simulation and funding reads in launched preflight', async () => {
  const pack = await preflight()
  expect(rpcClient).not.toHaveBeenCalled()
  expect(command).toHaveBeenCalledExactlyOnceWith('bash',['scripts/agentic/governance-handover.sh'])
  expect(pack.steps.filter(s=>['fund-owner','wrap','new-market'].includes(s.id)).map(s=>s.status)).toEqual(['satisfied','satisfied','satisfied'])
  expect(pack.bundles).toEqual([])
  expect(pack.errors).toEqual([])
})
