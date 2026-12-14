import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { ENGINE } from '../lib/agentic/appraisal/policy'
import { readSnapshot } from '../lib/agentic/appraisal/state'
import { OpsStore } from '../lib/agentic/ops/store'
import { rpcClient } from '../lib/agentic/ops/state'
import { assertLocalForkRpc } from '../lib/agentic/chains'
import { prepareNav } from '../lib/agentic/nav/service'
import { NavPolicySchema } from '../lib/agentic/nav/policy'

// Trusted local operator input only. No wallet/private key/provider or broadcast options.
const args = process.argv.slice(2)
if (args.length !== 2 && args.length !== 4) throw Error('usage: agentic-nav --submission file [--fork http://127.0.0.1:port]')
if (args[0] !== '--submission' || (args.length === 4 && args[2] !== '--fork')) throw Error('unsupported_arguments')
const path = resolve(args[1]), raw = JSON.parse(await readFile(path, 'utf8'))
const root = dirname(path), document = resolve(root, raw.document)
if (!document.startsWith(`${root}/`)) throw Error('document_must_be_local_sibling')
if (!['pdf', 'csv'].includes(raw.kind)) throw Error('unsupported_document_format')
const fork = args[3] ? assertLocalForkRpc(args[3]) : undefined
const client = rpcClient(fork ?? 'https://base-sepolia-rpc.publicnode.com')
const snapshot = await readSnapshot(84532, ENGINE, { fork, client })
const result = await prepareNav({ input: raw.report, bytes: await readFile(document), kind: raw.kind, meta: raw.meta, approval: raw.approval }, snapshot, NavPolicySchema.parse(raw.policy), client, new OpsStore(process.env.AGENTIC_SUPERVISOR_DIR ?? 'tmp/agentic-supervisor'))
console.log(JSON.stringify(result, null, 2))
