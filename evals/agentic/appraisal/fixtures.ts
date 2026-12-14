import { generateKeyPairSync, sign } from 'node:crypto'
import { ENGINE,HOOK,policy } from '@/lib/agentic/appraisal/policy'
import { fileHash,reportFields,intake } from '@/lib/agentic/appraisal/report'
import type { AppraisalSnapshot } from '@/lib/agentic/appraisal/state'
const { privateKey: key, publicKey } = generateKeyPairSync('ed25519')
export const fixturePublicKey = publicKey.export({ type: 'spki', format: 'pem' }).toString()
export const fixturePolicy = { ...policy, appraisers: [{ id: 'Fictional Mintware fixture valuer', publicKey: fixturePublicKey, validFrom: 0 }] }
/** Ephemeral signer; only its public key is injected into the ordinary policy schema. */
export function signedReport(value='100000000',date=1797033600){
 const body={assetId:'wcp7-fixture',valuePerUnit:value,currency:'USDC',valuationDate:date,valuer:'Fictional Mintware fixture valuer',method:'Synthetic test valuation',documentRef:'valuation.html'}
 const file=Buffer.from(`<!doctype html><title>TEST FIXTURE</title><h1>Fictional issuer, property token and allowlist</h1><pre>${reportFields(body)}</pre>`),sha256=fileHash(file)
 const input={...body,sha256,signature:sign(null,Buffer.from(`${reportFields(body)}\n${sha256}`),key).toString('hex')}
 return {input,file,report:intake(input,file,fixturePublicKey)}
}
export function snapshot():AppraisalSnapshot{return {chainId:84532,engine:ENGINE,hook:HOOK,block:'123',blockHash:`0x${'1'.repeat(64)}`,timestamp:1797033600,config:[500,1500,1000,3600,2592000,3000,10000,2000,604800],appraisalTick:230280,appraisedAt:1797030000,observedAt:1797020000,fresh:true,oracleReady:true,inSpec:true,band:{},keeper:policy.expectedKeeper as `0x${string}`,owner:policy.expectedKeeper as `0x${string}`,guardian:policy.expectedKeeper as `0x${string}`,paused:false,pendingKeeper:`0x${'0'.repeat(40)}`,pendingKeeperEta:0,pendingConfigEta:0,hasAppraisal:true,quoteIsCurrency0:true,assetDecimals:18,quoteDecimals:6,nav:'1000000000',balances:[],movements:[],driftUsed:0}}
