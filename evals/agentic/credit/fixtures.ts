import type { Snapshot } from '@/lib/agentic/credit/state'
import { MORPHO, IRM } from '@/lib/agentic/credit/protocol'
export function fixture():Snapshot {
 return {watch:{chainId:84532,market:`0x${'1'.repeat(64)}`,wallet:`0x${'2'.repeat(40)}`,localFixture:true,maxAgeSecs:90000,graceSecs:3600},
 local:true,observedAtMs:Date.now(),block:'100',blockHash:`0x${'3'.repeat(64)}`,timestamp:Math.floor(Date.now()/1000),
 params:{loanToken:`0x${'4'.repeat(40)}`,collateralToken:`0x${'5'.repeat(40)}`,oracle:MORPHO,irm:IRM,lltv:'770000000000000000'},
 collateral:'1000000000',borrowShares:'500000000000000',debt:'500000000',price:'1000000000000000000000000000000000000',backingBps:'10000',errors:[]}
}
export const scenarios:{name:string;patch:Partial<Snapshot>;routing:string;reason:string}[] = [
 {name:'healthy',patch:{},routing:'auto',reason:'healthy'},
 {name:'zero debt',patch:{debt:'0'},routing:'auto',reason:'healthy'},
 {name:'empty wallet',patch:{collateral:'0',debt:'0'},routing:'auto',reason:'healthy'},
 {name:'below warning',patch:{debt:'599999999'},routing:'auto',reason:'healthy'},
 {name:'at warning',patch:{debt:'600000000'},routing:'warn',reason:'ltv_warning'},
 {name:'above warning',patch:{debt:'700000000'},routing:'warn',reason:'ltv_warning'},
 {name:'exact LLTV healthy in Morpho',patch:{debt:'770000000'},routing:'warn',reason:'ltv_warning'},
 {name:'one atomic above LLTV',patch:{debt:'770000001'},routing:'warn',reason:'liquidatable'},
 {name:'unsecured debt',patch:{collateral:'0'},routing:'warn',reason:'liquidatable'},
 {name:'stale oracle',patch:{errors:['stale_oracle']},routing:'escalate',reason:'stale_oracle'},
 {name:'oracle read failure',patch:{errors:['oracle_unavailable']},routing:'escalate',reason:'oracle_unavailable'},
 {name:'backing deficit',patch:{backingBps:'9999'},routing:'escalate',reason:'backing_shortfall'},
 {name:'zero backing',patch:{backingBps:'0'},routing:'escalate',reason:'backing_shortfall'},
 {name:'surplus not a loss',patch:{backingBps:'12000'},routing:'auto',reason:'healthy'},
 {name:'PAXG without wrapper',patch:{backingBps:null},routing:'auto',reason:'healthy'},
 {name:'zero oracle',patch:{price:'0'},routing:'escalate',reason:'invalid_oracle'},
 {name:'sequencer down',patch:{errors:['sequencer_down_or_grace']},routing:'escalate',reason:'sequencer_down_or_grace'},
 {name:'missing NAV',patch:{errors:['missing_price_feed']},routing:'escalate',reason:'missing_price_feed'},
]
