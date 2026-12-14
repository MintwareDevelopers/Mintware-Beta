import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { journalEvent } from './supabase-store'

/** Streaming, ordered, restartable import. Validate the entire source before any writes. */
export async function importJournal(path: string, target?: { append(event: unknown): Promise<void> }) {
  async function scan(write: boolean) {
    let rows = 0
    const input = createReadStream(path, {encoding: 'utf8'})
    const lines = createInterface({input, crlfDelay: Infinity})
    try {
      for await (const line of lines) {
        if (!line.trim()) continue
        const {payload} = journalEvent(JSON.parse(line))
        if (write) await target!.append(payload)
        rows++
      }
    } finally { lines.close(); input.destroy() }
    return rows
  }
  const rows = await scan(false)
  if (target) await scan(true)
  return {dryRun: !target, rows}
}
