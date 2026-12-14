import { writeFile } from 'node:fs/promises'
import { createPublicClient,http,erc20Abi,keccak256,type Address } from 'viem'
import { agenticChains,chainIds } from '../../../lib/agentic/chains'
import { readAdmittedMarketsWithReport } from '../../../lib/agentic/markets'
const observations=[]
for(const id of [chainIds.baseSepolia,chainIds.robinhoodTestnet]) {
 const c=agenticChains[id];const url=process.env[c.rpcEnvVar]
 if(!url)continue
 const client=createPublicClient({transport:http(url,{timeout:15000,retryCount:0})})
 const report=await readAdmittedMarketsWithReport(id,{client})
 for(const market of report.markets){
  const blockNumber=BigInt(market.observedBlockNumber)
  const tokens=await Promise.all([market.currency0,market.currency1].map(async token=>{
   const address=token as Address;const [code,name,symbol,decimals]=await Promise.all([client.getCode({address,blockNumber}),client.readContract({address,abi:erc20Abi,functionName:'name',blockNumber}),client.readContract({address,abi:erc20Abi,functionName:'symbol',blockNumber}),client.readContract({address,abi:erc20Abi,functionName:'decimals',blockNumber})]);return {address,codeHash:keccak256(code!),name,symbol,decimals}
  }))
  observations.push({...market,codeHash:keccak256((await client.getCode({address:market.address as Address,blockNumber}))!),tokens,verification:'T2 pinned runtime hash, owner, quote/token/pool identity, activation, pause, engine version and snapshot; token code/metadata at same block'})
 }
 if(report.rejected.length)observations.push({chainId:id,rejected:report.rejected})
}
if(!observations.length)throw Error('No verified observations')
const report={observedAt:new Date().toISOString(),observations}
console.log(JSON.stringify(report,null,2))
await writeFile('docs/agentic/journey-address-verification.json',JSON.stringify(report,null,2)+'\n')
