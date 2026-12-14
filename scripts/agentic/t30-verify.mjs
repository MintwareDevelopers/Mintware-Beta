#!/usr/bin/env node
// Read-only: no wallet or sending method. Runtime identity checked again by each reader.
import { createPublicClient, http, parseAbi, keccak256 } from 'viem'
import { writeFile } from 'node:fs/promises'
if (process.argv.length !== 2) throw Error('No arguments accepted')
const addresses = ['0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb','0x46415998764C29aB2a25CbeA6254146D50D22687','0x2DC205F24BCb6B311E5cdf0745B0741648Aebd3d']
const evidence = {observedAt:new Date().toISOString(),source:'https://docs.morpho.org/developers/contracts/addresses/',versions:['Morpho Blue','AdaptiveCurveIRM','MorphoChainlinkOracleV2Factory'],audits:[
'https://github.com/morpho-org/morpho-blue/tree/main/audits',
'https://github.com/morpho-org/morpho-blue-irm/tree/main/audits',
'https://github.com/morpho-org/morpho-blue-oracles/tree/main/audits'],networks:[]}
for (const [chainId,url] of [[84532,'https://base-sepolia-rpc.publicnode.com'],[8453,'https://base-rpc.publicnode.com']]) {
 const c = createPublicClient({transport:http(url,{retryCount:0})}), block=await c.getBlock()
 if(await c.getChainId()!==chainId) throw Error('chain mismatch')
 const code = await Promise.all(addresses.map(async address => {const code=await c.getCode({address,blockNumber:block.number});if(!code || code==='0x') throw Error('missing code');return {address,bytes:(code.length-2)/2,codeHash:keccak256(code)}}))
 const abi = parseAbi(['function isIrmEnabled(address) view returns(bool)','function isLltvEnabled(uint256) view returns(bool)','function MORPHO() view returns(address)'])
 const irmEnabled=await c.readContract({address:addresses[0],abi,functionName:'isIrmEnabled',args:[addresses[1]],blockNumber:block.number})
 const lltvEnabled=await c.readContract({address:addresses[0],abi,functionName:'isLltvEnabled',args:[770000000000000000n],blockNumber:block.number})
 const irmMorpho=await c.readContract({address:addresses[1],abi,functionName:'MORPHO',blockNumber:block.number})
 if(!irmEnabled||!lltvEnabled||irmMorpho.toLowerCase()!==addresses[0].toLowerCase()) throw Error('invalid binding')
 evidence.networks.push({chainId,url,block:String(block.number),blockHash:block.hash,code,irmEnabled,lltvEnabled,irmMorpho})
}
await writeFile('docs/agentic/credit-address-verification.json',JSON.stringify(evidence,null,2)+'\n')
console.log('Verified Base and Base Sepolia; no sends')
