// Read-only compatibility bridge for the existing env-configured gateway verifier.
import { readRwaUnit } from '../lib/rwa/read'
import { rpcClient } from '../lib/agentic/ops/state'
import { assertLocalForkRpc } from '../lib/agentic/chains'
import { z } from 'zod'
import { errorClass } from '../lib/agentic/supervisor/errors'
try {
  const input = z.object({engine:z.string().regex(/^0x[0-9a-fA-F]{40}$/),rpc:z.string().url(),block:z.string().regex(/^\d+$/),local:z.boolean()}).strict().parse(JSON.parse(process.argv[2]))
  if (input.local) assertLocalForkRpc(input.rpc)
  const client = rpcClient(84532, input.local ? { fork: input.rpc } : { primary: input.rpc })
  if (await client.getChainId() !== (input.local ? 31337 : 84532)) throw Error('rpc_chain_mismatch')
  const head = await client.getBlock({blockNumber:BigInt(input.block)})
  console.log(JSON.stringify(await readRwaUnit({...client,getBlock:async()=>head}, input.engine as `0x${string}`)))
} catch (error) {
  console.error(errorClass(error))
  process.exitCode = 1
}
