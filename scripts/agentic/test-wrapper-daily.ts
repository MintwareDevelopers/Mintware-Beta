import { createPublicClient, http } from 'viem'
import { runTestWrapperDaily } from '../../lib/agentic/test-wrapper'
// Operator schedules this read-only job daily after receipt-backed activation.
// No dotenv, signer, database writes, or paid model calls.
const client = createPublicClient({transport:http(process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com',{retryCount:0,timeout:15000})})
runTestWrapperDaily(client).then(report => console.log(JSON.stringify(report))).catch(() => {
  console.error('T57 daily run unavailable: deployment binding or agent evidence failed')
  process.exitCode = 1
})
