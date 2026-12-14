import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {landPackage} from '../../../evals/agentic/launch/land-note'
import {agenticChains} from '../chains'
import {readLaunchFacts} from './facts'
const client=vi.hoisted(()=>({getChainId:vi.fn(),getBlockNumber:vi.fn(),getBlock:vi.fn(),getCode:vi.fn(),readContract:vi.fn()}))
vi.mock('viem',async original=>({...await original<typeof import('viem')>(),createPublicClient:()=>client}))
const cfg=agenticChains[84532].ownedLaunch!
const originalFactories=cfg.factories
beforeEach(()=>{
 vi.clearAllMocks();client.getChainId.mockResolvedValue(84532);client.getBlockNumber.mockResolvedValue(100n)
 client.getBlock.mockResolvedValue({number:95n,timestamp:12345n});client.getCode.mockResolvedValue('0x1234')
 client.readContract.mockImplementation(async({address}:{address:string})=>address===landPackage.asset.address?18:6)
})
afterEach(()=>{cfg.factories=originalFactories})
it('pins all owned reads and rejects a mismatched RPC chain before code reads',async()=>{
 const f=await readLaunchFacts(84532,landPackage);expect(f.block).toBe('95');expect(f.permissions?.checkerCode).toBe(true)
 for(const [args] of [...client.getCode.mock.calls,...client.readContract.mock.calls]) expect(args.blockNumber).toBe(95n)
 client.getCode.mockClear();client.getChainId.mockResolvedValue(46630)
 await expect(readLaunchFacts(84532,landPackage)).rejects.toThrow('rpc_chain_mismatch');expect(client.getCode).not.toHaveBeenCalled()
 await expect(readLaunchFacts(46630,landPackage)).rejects.toThrow('package_chain_mismatch')
})
it('checks admitted existing adapters against factory mapping, manager, token and checker',async()=>{
 const p=structuredClone(landPackage);p.permissions.factory='0x4444444444444444444444444444444444444444';p.permissions.adapter='0x5555555555555555555555555555555555555555'
 cfg.factories=[p.permissions.factory as `0x${string}`]
 let checker=p.permissions.allowlistChecker
 client.readContract.mockImplementation(async({address,functionName}:{address:string;functionName:string})=>{
  if(functionName==='decimals')return address===p.asset.address?18:6
  if(functionName==='POOL_MANAGER')return p.poolManager
  if(functionName==='allowListChecker')return checker
  if(functionName==='owner')return '0x6666666666666666666666666666666666666666'
  return p.asset.address
 })
 expect((await readLaunchFacts(84532,p)).permissions?.adapterVerified).toBe(true)
 checker=p.asset.address
 expect((await readLaunchFacts(84532,p)).permissions?.adapterVerified).toBe(false)
})
