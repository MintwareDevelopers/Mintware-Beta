import { agenticChains } from '../../../lib/agentic/chains'
import { sqrtAtTick } from '../../../lib/agentic/ops/math'
import { policyFor } from '../../../lib/agentic/ops/policy'
import type { OpsSnapshot } from '../../../lib/agentic/ops/state'
const trust=agenticChains[84532].marketTrust!
export const snapshot:OpsSnapshot={chainId:84532,engine:trust.engine.toLowerCase(),block:'100',blockHash:`0x${'a'.repeat(64)}`,timestamp:2000000000,codeHash:trust.codeHashes[0],owner:trust.owner,admitted:true,activated:true,paused:false,errors:[],marks:['1000000000000000000','1000000000000000000'],sequencerHealthy:true,quoteIndex:0,balances:[{token:'0x0000000000000000000000000000000000000001',decimals:18,engine:'0',idle:'30000000000000000000'},{token:'0x0000000000000000000000000000000000000002',decimals:18,engine:'0',idle:'30000000000000000000'}],nav:'100000000000000000000',sqrtPriceX96:String(sqrtAtTick(0)),tick:0,tickLower:-200,tickUpper:200,tickSpacing:10,fee:3000,edgeTicks:20,maxRecenterTickMove:1000,lastRecenterAt:'0',cooldown:'3600',liquidity:'2000000000000000000000',fees:['0','0'],spotQuote:'1000000000000000000',markQuote:'1000000000000000000',bandBps:500,criticalAlerts:[],withdrawalsPending:false}
export const policy={...policyFor(84532,trust.engine)!,minimumDeployQuote:'1000000000000000000',harvestThresholdQuote:'10000000000000000'}
