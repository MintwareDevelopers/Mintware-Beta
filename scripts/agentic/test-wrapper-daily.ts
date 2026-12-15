import { runWrappedMarketDaily } from '../../lib/agentic/wrapped-market'
import { createPublicClient, http } from 'viem'
import { runTestWrapperDaily } from '../../lib/agentic/test-wrapper'
// Operator schedules this read-only job daily after receipt-backed activation.
// No dotenv, signer, database writes, or paid model calls.
const client = createPublicClient({transport:http(process.env.BASE_SEPOLIA_RPC_URL ?? 'https://base-sepolia-rpc.publicnode.com',{retryCount:0,timeout:15000})})
Promise.all([runTestWrapperDaily(client),runWrappedMarketDaily(client)]).then(([wrapper,market]) => console.log(JSON.stringify({wrapper,market}))).catch(() => {
  console.error('T57/T60 daily run unavailable: deployment binding or agent evidence failed')
  process.exitCode = 1
})
