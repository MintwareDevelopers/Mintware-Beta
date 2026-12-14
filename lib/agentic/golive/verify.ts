import { keccak256, type Address, type Hex, type PublicClient } from 'viem'
import { BundleSchema, type Bundle } from './model'
/** Transaction identity comes from RPC, never from caller-supplied receipt fields. */
export async function verifyBundle(bundle:Bundle,hash:Hex,client:PublicClient,local=false) {
  BundleSchema.parse(bundle)
  if(await client.getChainId()!==(local?31337:bundle.chainId)) throw Error('wrong_chain')
  const [receipt,tx]=await Promise.all([client.getTransactionReceipt({hash}),client.getTransaction({hash})])
  if(receipt.status!=='success') throw Error('reverted')
  const same=(a:string|null|undefined,b:string|null|undefined)=>(a??'').toLowerCase()===(b??'').toLowerCase()
  if(!same(tx.to,bundle.to)||!same(receipt.to,bundle.to)) throw Error('wrong_target')
  if(!same(tx.from,bundle.from)||!same(receipt.from,bundle.from)) throw Error('wrong_sender')
  if(!same(tx.input,bundle.data)||tx.value!==BigInt(bundle.value)) throw Error('wrong_calldata_or_value')
  if(tx.chainId!==undefined && tx.chainId!==(local?31337:bundle.chainId)) throw Error('wrong_chain')
  if(bundle.nonce!==undefined && BigInt(tx.nonce)!==BigInt(bundle.nonce)) throw Error('wrong_nonce')
  if(bundle.createdAddress && !same(receipt.contractAddress,bundle.createdAddress)) throw Error('wrong_created_address')
  if((await client.getBlock({blockNumber:receipt.blockNumber})).hash!==receipt.blockHash) throw Error('receipt_reorg')
  for(const check of bundle.checks) {
    if(check.kind==='code') {
      const code=await client.getCode({address:check.to as Address,blockNumber:receipt.blockNumber})
      if(!code||code==='0x'||check.hash&&!same(keccak256(code),check.hash)) throw Error('post_state_code')
    } else {
      const r=await client.call({to:check.to as Address,data:check.data as Hex,blockNumber:receipt.blockNumber})
      if(!same(r.data,check.expected)) throw Error('post_state_call')
    }
  }
  return {id:bundle.id,hash,block:String(receipt.blockNumber),contractAddress:receipt.contractAddress}
}
