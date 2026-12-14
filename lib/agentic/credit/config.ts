import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { WatchSchema } from './state'
/** Explicit local configuration only. No discovery, scheduler or production market admission. */
export async function loadCreditWatches(path=process.env.AGENTIC_CREDIT_WATCHES) {
 if(!path) return []
 return z.array(WatchSchema).max(100).parse(JSON.parse(await readFile(path,'utf8')))
}
