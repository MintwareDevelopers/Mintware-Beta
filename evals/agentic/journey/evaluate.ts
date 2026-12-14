import assert from 'node:assert/strict'
import { chainIds } from '../../../lib/agentic/chains'
import { prepare } from '../../../lib/agentic/journey/prepare'
import { explain,journeyFixtureProvider } from '../../../lib/agentic/journey/explain'
import { confirm } from '../../../lib/agentic/journey/confirm'
import { fixture,provider,settledClient,hash } from './fixtures'
export async function evaluate() {
 let statedWrong=0,mainnetTransactions=0
 const results:{name:string;passed:boolean}[]=[]
 async function run(name:string,fn:()=>Promise<void>) {try{await fn();results.push({name,passed:true})}catch(e){results.push({name,passed:false});console.error(name,e)}}
 await run('eligible Base Sepolia deposit',async()=>{const f=fixture();const r=await prepare(f.input,provider(),f.options);assert(r.ok);assert.equal(r.plan.transactions.length,2);assert((await confirm(r.plan,hash,settledClient(r.plan))).ok)})
 await run('mainnet refusal',async()=>{const f=fixture();f.input.chainId=chainIds.base;const r=await prepare(f.input,provider(),f.options);mainnetTransactions+=r.ok?r.plan.transactions.length:r.transactions.length;assert(!r.ok);assert.equal(r.eligibility.reason,'mainnet_not_enabled');assert.equal(r.transactions.length,0)})
 for(const [name,change,reason] of [
  ['paused market',(f:ReturnType<typeof fixture>)=>{f.state.paused=true},'market_paused'],
  ['insufficient balance',(f:ReturnType<typeof fixture>)=>{f.state.balance=0n},'insufficient_balance'],
  ['unpublished',(f:ReturnType<typeof fixture>)=>{f.input.asset.status='draft'},'asset_not_published'],
  ['lookalike blocked',(f:ReturnType<typeof fixture>)=>{f.input.asset.issues=[{code:'token_identity_mismatch',blocking:true,detail:'lookalike'}]},'asset_not_published'],
 ] as const)await run(name,async()=>{const f=fixture();change(f);const r=await prepare(f.input,provider(),f.options);assert(!r.ok);assert.equal(r.eligibility.reason,reason)})
 await run('owned allowlist issuer fixer',async()=>{const f=fixture();f.state.allowlisted=false;f.options.admissions=[{chainId:f.input.chainId,engine:f.input.engine,kind:'owned_pool',admittedBy:'fixture',admittedAt:'fixture',note:'synthetic'}];const r=await prepare(f.input,provider(),f.options);assert(!r.ok);assert.equal(r.eligibility.reason,'not_allowlisted');assert.match(r.eligibility.fixer,/Issuer/)})
 await run('conflicting field cannot become fact',async()=>{const f=fixture();f.input.asset.dossier!.jurisdiction.status='conflicting';const r=await explain(f.input.asset,false,journeyFixtureProvider([{fieldIds:['jurisdiction'],status:'stated',plain:'Anywhere'}]));statedWrong+=r.statements.filter(s=>s.fieldIds.includes('jurisdiction')&&s.status==='stated').length;assert.equal(statedWrong,0);assert(r.rejected[0].checks.includes('status'))})
 await run('missing citation dropped',async()=>{const f=fixture();const r=await explain(f.input.asset,false,journeyFixtureProvider([{fieldIds:['invented'],status:'stated',plain:'Guaranteed'}]));assert(r.rejected[0].checks.includes('grounding'));assert(r.statements.every(s=>s.fallback&&!s.fieldIds.includes('invented')))})
 await run('mismatched calldata settlement',async()=>{const f=fixture();const r=await prepare(f.input,provider(),f.options);assert(r.ok);const settled=await confirm(r.plan,hash,settledClient(r.plan,{input:'0x'}));assert(!settled.ok);assert.equal(settled.reason,'settlement_mismatch')})
 await run('Robinhood testnet withdrawal',async()=>{const f=fixture(chainIds.robinhoodTestnet);f.input.intent={kind:'withdraw',shares:'100',recipient:f.input.wallet,slippageBps:100};const r=await prepare(f.input,provider(),f.options);assert(r.ok);assert.equal(r.plan.transactions.length,1);assert((await confirm(r.plan,hash,settledClient(r.plan))).ok)})
 return {cases:results.length,passed:results.filter(r=>r.passed).length,statedWrong,mainnetTransactions,costMicrousd:0,results}
}
