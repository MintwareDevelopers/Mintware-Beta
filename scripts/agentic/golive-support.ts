import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { parseUnits } from 'viem'
export const BASE='https://base-sepolia-rpc.publicnode.com'
export const RH='https://rpc.testnet.chain.robinhood.com'
/** Read only named non-secret variables. Never enumerate an ambient wallet environment. */
export function environment(extra:Record<string,string>={}) {
  const env:NodeJS.ProcessEnv={NODE_ENV:'test',PATH:`${homedir()}/.foundry/bin:${process.env.PATH??'/usr/bin:/bin'}`,HOME:homedir(),
    BASE_SEPOLIA_RPC_URL:BASE,BASE_RPC_URL:'https://base-rpc.publicnode.com',ROBINHOOD_TESTNET_RPC_URL:RH,
    AGENTIC_MONITOR_TENANT_ID:'',AGENTIC_PROVIDER:'fixture',...extra}
  return env
}
export async function command(file:string,args:string[],extra:Record<string,string>={}) {
  try { const r=await promisify(execFile)(file,args,{env:environment(extra),encoding:'utf8',timeout:600000,maxBuffer:32*1024*1024});return {ok:true,output:r.stdout+r.stderr} }
  catch(e) {const r=e as {stdout?:string;stderr?:string;code?:unknown};return {ok:false,output:(r.stdout??'')+(r.stderr??'')+`\nExit: ${r.code}`}}
}
export async function localInput(path:string) {
  const actual=await realpath(resolve(path)),root=await realpath(process.cwd())
  if(!actual.startsWith(root+sep)||actual.split(sep).some(p=>p==='.env'||p.startsWith('.env.'))) throw Error('worktree_non_env_input_required')
  return actual
}
export async function artifact(root:string):Promise<any> {
  for(const entry of await readdir(root,{withFileTypes:true})) {
    const file=resolve(root,entry.name)
    if(entry.isDirectory()) {const result=await artifact(file);if(result)return result}
    else if(entry.name==='run-latest.json') return JSON.parse(await readFile(file,'utf8'))
  }
}
export function requirements(log:string) {
  const number=(name:string)=>{const m=log.match(new RegExp(`(?:^|\\n)\\s*${name}\\s+(\\d+(?:\\.\\d+)?)`));if(!m)throw Error(`missing_requirement:${name}`);return m[1]}
  return {block:number('block'),usdc:number('Seed USDC raw required'),weth:number('Seed WETH raw required'),
    gas:String(parseUnits(number('Recommended execution ETH \\(2x base fee \\+ 1 gwei\\)'),18))}
}
