/** Explicit, offline-input appraiser command: pnpm exec tsx scripts/ops/sign-rwa-appraisal.ts input.json output.json.
 * Input contains the reviewed hook/chain/appraiser, price/tick, observation, expiry, nonce, report hash and epoch.
 * Produces public signature material only. No transaction is sent; preparation still simulates against the hook.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { signAppraisal } from '../../lib/agentic/appraisal/signature'
const [input, output] = process.argv.slice(2)
if (!input || !output || input === output) throw Error('usage: sign-rwa-appraisal.ts input.json output.json')
const signed = await signAppraisal(JSON.parse(await readFile(input, 'utf8')))
await writeFile(output, `${JSON.stringify(signed, null, 2)}\n`, { flag: 'wx' })
