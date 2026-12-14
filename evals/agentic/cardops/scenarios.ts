import type { Snapshot } from '@/lib/agentic/cardops/state'
import type { Policy } from '@/lib/agentic/cardops/policy'
export const balance=(s:Snapshot,n:string)=>{s.balance=n;s.context.dbBalance=n}
type Scenario={name:string;change:(s:Snapshot,p:Policy)=>void;reason:string;action?:string;routing?:string}
export const scenarios:Scenario[]=[
  {name:'within band',change:()=>{},reason:'within_band'},
  {name:'below low watermark',change:s=>balance(s,'20000000'),reason:'below_low_watermark',action:'refill'},
  {name:'refund above band',change:s=>balance(s,'150000000'),reason:'above_high_watermark',action:'sweep'},
  {name:'user cap would be exceeded',change:s=>{balance(s,'0');s.userUsed='950000000';s.userRemaining='50000000'},reason:'refill_exceeds_cap'},
  {name:'global cap exhausted',change:s=>{s.globalUsed=s.globalCap;s.globalRemaining='0'},reason:'cap_exhausted'},
  {name:'user cap exhausted',change:s=>{s.userUsed=s.userCap;s.userRemaining='0'},reason:'cap_exhausted'},
  {name:'destination pending',change:s=>{s.proposed=s.buffer;s.eta=String(s.timestamp+172800)},reason:'destination_pending'},
  {name:'gateway paused',change:s=>{s.gatewayPaused=true},reason:'paused'},
  {name:'vault paused',change:s=>{s.vaultPaused=true},reason:'paused'},
  {name:'Earn illiquid',change:s=>{balance(s,'0');s.adapterLiquid='0';s.liquid='0'},reason:'earn_illiquid'},
  {name:'Earn liquidity floor',change:s=>{balance(s,'0');s.adapterLiquid='105000000';s.liquid='105000000'},reason:'earn_illiquid'},
  {name:'spend anomaly',change:s=>{s.context.settled.push({id:'fraud',amount:'101000000',at:s.timestamp})},reason:'spend_anomaly'},
  {name:'DB disagrees',change:s=>{s.context.dbBalance='1'},reason:'balance_mismatch'},
  {name:'retune after five settles',change:s=>{s.context.tunedThrough=s.timestamp-30*86400},reason:'new_settled_spend',action:'retune'},
  {name:'short history',change:s=>{s.context.settled=[]},reason:'short_history',routing:'ask'},
  {name:'mainnet refuses',change:s=>{s.chainId=8453},reason:'testnet_required'},
  {name:'policy cannot raise contract caps',change:(_,p)=>{p.dailyAmountCap='1000000001'},reason:'policy_exceeds_contract_caps'},
  {name:'nonregistered destination',change:s=>{s.context.expectedDestination=s.vault},reason:'destination_mismatch'},
  {name:'float string amount',change:s=>{s.balance='1.5'},reason:'invalid_snapshot'},
  {name:'count exhausted',change:s=>{balance(s,'0');s.refillsToday=4},reason:'refill_count_exhausted'},
  {name:'no destination',change:s=>{s.buffer='0x0000000000000000000000000000000000000000'},reason:'destination_unset'},
  {name:'relayer missing',change:s=>{s.relayerAuthorized=false},reason:'relayer_missing'},
  {name:'no shares',change:s=>{balance(s,'0');s.shares='0';s.earnAssets='0'},reason:'insufficient_shares'},
  {name:'at low boundary',change:s=>balance(s,'80000000'),reason:'within_band'},
  {name:'at high boundary',change:s=>balance(s,'120000000'),reason:'within_band'},
  {name:'policy float rejected',change:(_,p)=>{p.maxRefillsPerDay=1.5},reason:'invalid_policy'},
  {name:'inconsistent cap remaining',change:s=>{s.userRemaining='1'},reason:'inconsistent_caps'},
  {name:'future settle rejected',change:s=>{s.context.settled[0].at=s.timestamp+1},reason:'inconsistent_snapshot'},
]
