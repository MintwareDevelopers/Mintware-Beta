import { it, expect, vi } from 'vitest'
import type { PublicClient } from 'viem'
import { readLiquidFeeState } from './liquid'
import { capitalFacts } from '../capital/facts'
import { blankPosition } from '../capital/read'
const hook = '0x1111111111111111111111111111111111111111' as const
function fixture() {
  const readContract=vi.fn(async ({ functionName, blockNumber }: { functionName: string; blockNumber: bigint }) => {
    expect(blockNumber).toBe(6000n)
    if(functionName==='liquidConfig') return [500,1500,500,3000,10000,50000,90000,false,false,0,0]
    if(functionName==='liquidFeeState') return [50000,false,false]
    if(functionName==='pendingLiquidConfigEta') return 100n
    return false
  })
  const getContractEvents=vi.fn(async () => [{ args: { feePips: 50000 } }])
  return { readContract, getContractEvents }
}
it('pins quotes and scans every requested event chunk', async () => {
  const rpc=fixture();const state=await readLiquidFeeState(rpc as unknown as PublicClient,hook,6000n,1n)
  expect(state).toMatchObject({fresh:false,fees:[50000,50000],unavailableEvents:2,fromBlock:'1',throughBlock:'6000'})
  expect(rpc.readContract.mock.calls.some(([call]) => call.functionName === 'mode')).toBe(false)
  expect(rpc.getContractEvents).toHaveBeenNthCalledWith(1,expect.objectContaining({fromBlock:1n,toBlock:5000n}))
  expect(rpc.getContractEvents).toHaveBeenNthCalledWith(2,expect.objectContaining({fromBlock:5001n,toBlock:6000n}))
  const p=blankPosition('liquid',84532,hook,'6000');p.kind='market';p.liquidFee=state
  const texts=capitalFacts({label:'Testnet only',wallet:hook,blocks:{},positions:[p],unavailable:[],excluded:[]}).map(f=>f.text)
  expect(texts.some(t=>t.startsWith('Swap fees rise when trades push'))).toBe(true)
  expect(texts.some(t=>t.includes('reference price is unavailable'))).toBe(true)
})
it('does not convert failed logs or reads into healthy state',async()=>{
  const rpc=fixture();rpc.getContractEvents.mockRejectedValueOnce(Error('rpc failed'))
  await expect(readLiquidFeeState(rpc as unknown as PublicClient,hook,6000n,1n)).rejects.toThrow('rpc failed')
  await expect(readLiquidFeeState(rpc as unknown as PublicClient,hook,6000n,6001n)).rejects.toThrow('invalid_liquid_log_window')
})
