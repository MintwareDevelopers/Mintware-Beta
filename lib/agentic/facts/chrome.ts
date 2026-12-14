import type { Source } from '../sources'
import { snapshotText } from './spans'

/** Prepare a corpus before splitting it into asset bundles. Keep offsets into unchanged text. */
export function prepareFactSources(sources: Source[]): Source[] {
  const texts = sources.map(snapshotText)
  const lines = texts.map(text => new Set(text.split('\n')))
  return sources.map((source, index) => {
    const peers = sources.flatMap((peer, i) => peer.url !== source.url && new URL(peer.url).hostname === new URL(source.url).hostname ? [lines[i]] : [])
    const chrome = [...(source.chrome ?? [])]
    let start = 0, blockStart = -1
    const flush = (end: number) => {
      if (blockStart >= 0 && texts[index].slice(blockStart, end).trim().length >= 30) chrome.push({ start: blockStart, end })
      blockStart = -1
    }
    for (const line of texts[index].split('\n')) {
      const shared = !line.trim() || peers.some(lines => lines.has(line))
      if (shared && peers.length) { if (blockStart < 0) blockStart = start }
      else flush(start)
      start += line.length + 1
    }
    flush(texts[index].length)
    const merged: NonNullable<Source['chrome']> = []
    for (const span of chrome.sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1)
      if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
      else merged.push({ ...span })
    }
    return merged.length ? { ...source, chrome: merged } : source
  })
}
