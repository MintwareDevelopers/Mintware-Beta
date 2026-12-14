import { readFile } from 'node:fs/promises'
import { RedemptionWatchSchema } from './read'
/** Explicit local operator configuration. No ambient database, scheduler or admission change. */
export async function loadRedemptionWatches(path?: string) {
  return path ? RedemptionWatchSchema.array().parse(JSON.parse(await readFile(path,'utf8'))) : []
}
