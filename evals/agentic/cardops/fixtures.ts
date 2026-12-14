import { member, relayer } from '@/lib/agentic/cardops/execute'
import type { Snapshot, Context } from '@/lib/agentic/cardops/state'
export const fixtureContext:Context={
  member:member.address.toLowerCase() as `0x${string}`,relayer:relayer.address.toLowerCase() as `0x${string}`,
  expectedDestination:member.address.toLowerCase() as `0x${string}`,dbBalance:'100000000',
  sizing:{mean:'100000000',stdev:'0',sigmaPeriodSecs:86400,leadTimeSecs:3600},tunedThrough:1728000000,
  settled:Array.from({length:5},(_,i)=>({id:`settle-${i}`,amount:'1000000',at:1728000000-86400-i*3600})),
}
export function fixture():Snapshot{return {
  chainId:84532,gateway:'0x1111111111111111111111111111111111111111',vault:'0x2222222222222222222222222222222222222222',asset:'0x3333333333333333333333333333333333333333',adapter:'0x4444444444444444444444444444444444444444',
  block:'123',blockHash:`0x${'a'.repeat(64)}`,timestamp:1728000000,context:structuredClone(fixtureContext),
  buffer:fixtureContext.member,destination:fixtureContext.member,proposed:'0x0000000000000000000000000000000000000000',eta:'0',
  currentTarget:'100000000',balance:'100000000',shares:'2000000000000',earnAssets:'2000000000',totalAssets:'2000000000',totalSupply:'2000000000000',vaultCash:'0',adapterLiquid:'2000000000',liquid:'2000000000',
  userCap:'1000000000',globalCap:'1000000000',userUsed:'0',globalUsed:'0',userRemaining:'1000000000',globalRemaining:'1000000000',resetAt:1728086400,refillsToday:0,gatewayPaused:false,vaultPaused:false,relayerAuthorized:true,
}}
