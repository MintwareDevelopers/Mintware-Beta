import { writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import type { Address } from 'viem'
import { localCapitalView } from '../lib/agentic/capital/service'
const { values } = parseArgs({ options: { address: { type: 'string', default: '0x9c646C48a302f4725450669f1218d3FDb3e933AD' } } })
if (!/^0x[0-9a-f]{40}$/i.test(values.address!)) throw Error('invalid_wallet')
const view = await localCapitalView(values.address as Address)
await writeFile('evals/agentic/capital/first-view.json', JSON.stringify(view, null, 2) + '\n')
const lines = ['# First capital view — T21', '', `Read-only observation: ${new Date().toISOString()}. Wallet: \`${view.snapshot.wallet}\`. Testnet only. No transactions sent.`, '', 'Amounts below are raw token base units; products are not summed across tokens or chains.', '', ...Object.entries(view.snapshot.blocks).map(([chain, b]) => `- Chain ${chain}: block ${b.number}, hash \`${b.hash}\`, timestamp ${new Date(b.timestamp * 1000).toISOString()}.`), '', ...view.snapshot.excluded.map(e => `- Excluded: ${e}.`), ...view.snapshot.unavailable.map(e => `- Unavailable: ${e.id} — ${e.reason}.`), '', ...view.snapshot.positions.flatMap(p => [`## ${p.id}`, '', ...view.facts.filter(f => f.positionId === p.id).map(f => `${f.text} Source: \`${f.fields.join(', ')}\`.`), '']), 'Evidence: [snapshot and typed facts](../../evals/agentic/capital/first-view.json).', '', 'A point-in-time simulation is not a promise of future settlement. Supervisor conditions retain their original timestamps. If the inbox is unavailable, blockers are unknown. The recorded card program is never counted as live wallet capital.', '', 'Reproduce with the trust environment in [operations-supervisor.md](operations-supervisor.md), then `node node_modules/tsx/dist/cli.mjs scripts/agentic-capital.ts`. No model or private key is used.', '']
await writeFile('docs/agentic/capital-first-view.md', lines.join('\n'))
console.log(JSON.stringify({ blocks: view.snapshot.blocks, positions: view.snapshot.positions.length, unavailable: view.snapshot.unavailable }))
