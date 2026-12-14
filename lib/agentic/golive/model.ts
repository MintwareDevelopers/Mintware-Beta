import { z } from 'zod'
import type { Entry } from '../supervisor/registry'
import { decodeFunctionData, encodeFunctionData, parseAbi, type Hex } from 'viem'
const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/)
const hex = z.string().regex(/^0x(?:[0-9a-fA-F]{2})*$/)
const amount = z.string().regex(/^(0|[1-9][0-9]*)$/)
export const CheckSchema = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('code'),to:address,hash:hex.optional()}),
  z.object({kind:z.literal('call'),to:address,data:hex,expected:hex}),
])
export const BundleSchema = z.object({
  id:z.string().regex(/^[a-z0-9-]+$/), chainId:z.union([z.literal(84532),z.literal(46630)]),
  from:address, to:address.nullable(), data:hex, value:amount, nonce:amount.optional(),
  decode:z.string().min(1), source:z.string().min(1), expected:z.string().min(1),
  checks:z.array(CheckSchema).min(1), expiresAt:z.number().int().positive(),
  contractName:z.string().optional(), createdAddress:address.optional(),
}).strict()
export type Bundle = z.infer<typeof BundleSchema>
export const StepSchema = z.object({id:z.string().regex(/^[a-z0-9-]+$/),market:z.string(),title:z.string(),
  status:z.enum(['blocked','ready','satisfied','unavailable']),dependsOn:z.array(z.string()),
  detail:z.string(),bundleIds:z.array(z.string()),evidence:z.array(z.string())}).strict()
export type Step = z.infer<typeof StepSchema>
/** Completed launch prerequisites carry committed receipt evidence and no signing bundles. */
export function launchedMarketSteps(entry: Entry): Step[] {
  const launch = entry.newMarket
  if (launch?.status !== 'launched') return []
  const detail = `Done: engine ${launch.engine} launched ${launch.launchedAt}; deployment transaction ${launch.deployTx}.`
  const evidence = [`https://sepolia.basescan.org/address/${launch.engine}`, `https://sepolia.basescan.org/tx/${launch.deployTx}`]
  return [
    {id: 'fund-owner', title: 'Fund the owner', dependsOn: []},
    {id: 'wrap', title: 'Wrap WETH', dependsOn: ['fund-owner']},
    {id: 'new-market', title: 'Deploy and migrate the new market', dependsOn: ['wrap']},
  ].map(step => ({...step, market: entry.id, status: 'satisfied', detail, evidence, bundleIds: []}))
}
export const PackSchema = z.object({version:z.literal(1),createdAt:z.string().datetime(),mode:z.enum(['public-read-only','local-rehearsal']),
  steps:z.array(StepSchema),bundles:z.array(BundleSchema),inbox:z.array(z.record(z.unknown())),
  funding:z.record(z.string()).nullable(),errors:z.array(z.string()),}).strict().superRefine((p,ctx)=>{
  const ids=new Set(p.bundles.map(b=>b.id))
  if(ids.size!==p.bundles.length||p.steps.some(s=>s.bundleIds.some(id=>!ids.has(id))))
    ctx.addIssue({code:'custom',message:'unique referenced bundle IDs required'})
  try {ordered(p.steps)}catch {ctx.addIssue({code:'custom',message:'valid dependency graph required'})}
})
export type Pack = z.infer<typeof PackSchema>
export function ordered(steps:Step[]):Step[] {
  const byId=new Map(steps.map(s=>[s.id,s])), done=new Set<string>(), visiting=new Set<string>(), result:Step[]=[]
  if(byId.size!==steps.length) throw Error('duplicate_step')
  const visit=(id:string)=>{
    if(done.has(id)) return
    if(visiting.has(id)) throw Error('dependency_cycle')
    const step=byId.get(id); if(!step) throw Error('missing_dependency')
    visiting.add(id); step.dependsOn.forEach(visit); visiting.delete(id);done.add(id);result.push(step)
  }
  steps.forEach(s=>visit(s.id)); return result
}
/** Safe Builder has no CREATE transaction. Never substitute a zero address or change msg.sender. */
export function safeBuilder(bundle:Bundle) {
  BundleSchema.parse(bundle)
  if(!bundle.to) return {supported:false as const,reason:'EOA CREATE cannot be represented by Safe Transaction Builder; use the original deployment script. A Safe changes sender and CREATE addresses.'}
  return {supported:true as const, version:'1.0',chainId:String(bundle.chainId),createdAt:bundle.expiresAt-900000,
    meta:{name:bundle.id,description:`${bundle.decode}. Required sender ${bundle.from}. ${bundle.expected}. Import only into the required sender Safe; an EOA-owned call is not authorized from another Safe.`},
    transactions:[{to:bundle.to,value:bundle.value,data:bundle.data,contractMethod:null,contractInputsValues:null}]}
}
export function castLine(bundle:Bundle) {
  BundleSchema.parse(bundle)
  const rpc=bundle.chainId===84532?'https://base-sepolia-rpc.publicnode.com':'https://rpc.testnet.chain.robinhood.com'
  return `cast send ${bundle.to ? `${bundle.to} ${bundle.data}` : `--create ${bundle.data}`} --value ${bundle.value} --chain ${bundle.chainId}${bundle.nonce===undefined?'':` --nonce ${bundle.nonce}`} --rpc-url ${rpc} --private-key $DEPLOYER_PRIVATE_KEY`
}
export function decodeRoundTrip(signature:string,data:Hex) {
  const abi=parseAbi([`function ${signature}`] as string[]), decoded=decodeFunctionData({abi,data})
  if(encodeFunctionData({abi,functionName:decoded.functionName,args:decoded.args}).toLowerCase()!==data.toLowerCase()) throw Error('calldata_roundtrip_failed')
  return JSON.stringify(decoded,(_,v)=>typeof v==='bigint'?String(v):v)
}
export function stepFor(scope:string,key:string):string|undefined {
  if(key.startsWith('roles:')) return 'governance'
  if(scope==='base-engine') return key==='new-market-funding'?'fund-owner':key==='pool_mark_deviation'?'new-market':undefined
  if(scope==='rwa-engine') return 'appraisal'
  if(scope==='robinhood-engine') return 'robinhood-depth'
}
export function markdown(pack:Pack) {
  return `# Go-live owner pack — ${pack.createdAt}\n\n${pack.mode}. Historical snapshot; regenerate immediately before signing. No transactions sent.\n\n`+
    (pack.funding?`Funding (raw token units unless labelled):\n\n${Object.entries(pack.funding).map(([k,v])=>`- ${k}: ${v}`).join('\n')}\n\n`:pack.steps.some(s=>s.id==='new-market'&&s.status==='satisfied')?'Market launched; no launch funding required.\n\n':'Funding unavailable; do not use an old estimate.\n\n')+
    ordered(pack.steps).map((s,i)=>`## ${i+1}. ${s.title} (${s.status})\n\nStep: ${s.id}; market: ${s.market}; dependencies: ${s.dependsOn.join(', ')||'none'}.\n\n${s.detail}\n\n${s.bundleIds.map(id=>{
      const b=pack.bundles.find(b=>b.id===id)!;return `### ${b.id}\n\nChain ${b.chainId}; sender ${b.from}; target ${b.to??'CREATE'}; value ${b.value} wei.\n\nDecode: ${b.decode}\n\nExpected: ${b.expected}\n\nSource: ${b.source}\n\n\`\`\`sh\n${castLine(b)}\n\`\`\`\n\nSafe form: ${safeBuilder(b).supported?'available; required sender must be the Safe':'unsupported for EOA CREATE'}\n`
    }).join('\n')}`).join('\n\n')+`\n\n## Observed inbox\n\n${pack.inbox.map(i=>`- ${i.scope} / ${i.key} (${i.type}, ${i.audience}): ${i.title}`).join('\n')}\n\nErrors: ${pack.errors.join('; ')||'none'}\n`
}
