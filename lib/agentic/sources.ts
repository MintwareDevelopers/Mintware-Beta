import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { load } from 'cheerio'
import { z } from 'zod'

export const SourceSchema = z.object({
  chrome: z.array(z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }).strict().refine(s => s.end > s.start)).optional(),
  trust: z.enum(['untrusted', 'injected']).optional(), // Operator flag on the saved snapshot, never a model assertion.
  sourceId: z.string().min(1).max(200), url: z.string().url(),
  contentHash: z.string().regex(/^0x[a-f0-9]{64}$/), fetchedAt: z.string().datetime(),
  rows: z.array(z.object({ page: z.number().int().positive(), label: z.string().trim().min(1).max(500_000), value: z.string().trim().min(1).max(500_000) }).strict()).max(10_000).optional(),
  sections: z.array(z.object({ page: z.number().int().positive(), text: z.string().max(500_000) }).strict()).min(1).max(500),
}).strict()
export type Source = z.infer<typeof SourceSchema>
export const sha256 = (value: string | Uint8Array) => `0x${createHash('sha256').update(value).digest('hex')}`
export const MAX_SOURCE_BYTES = 5_000_000

export async function extractSource(bytes: Uint8Array, meta: { sourceId: string; url: string; fetchedAt: string }, kind: 'html' | 'pdf'): Promise<Source> {
  if (bytes.length > MAX_SOURCE_BYTES) throw new Error('source_too_large')
  let sections: Source['sections']
  const rows: NonNullable<Source['rows']> = []
  const addRow = (page: number, cells: string[]) => {
    const [label, ...values] = cells.map(cell => cell.replace(/\s+/gu, ' ').trim())
    const value = values.join(' ').trim()
    if (label && value) rows.push({ page, label, value })
  }
  if (kind === 'pdf') {
    const { PDFParse } = await import('pdf-parse')
    const parser = new PDFParse({ data: bytes })
    try {
      sections = (await parser.getText()).pages.map(p => ({ page: p.num, text: p.text }))
      for (const page of (await parser.getTable()).pages)
        for (const table of page.tables) for (const cells of table) addRow(page.num, cells)
    }
    finally { await parser.destroy() }
  } else {
    const $ = load(Buffer.from(bytes).toString('utf8'))
    $('script,style,noscript,template').remove()
    $('tr').each((_, row) => {
      const cells = $(row).children('th,td')
      // Nested/merged cells do not establish an unambiguous complete row.
      if (!cells.find('table').length && !cells.is('[rowspan],[colspan]'))
        addRow(1, cells.map((_, cell) => $(cell).text()).get())
    })
    $('dt').each((_, label) => {
      const values = $(label).nextUntil('dt')
      if (values.length && values.toArray().every(node => $(node).is('dd')))
        addRow(1, [$(label).text(), ...values.map((_, value) => $(value).text()).get()])
    })
    // Captured Ondo product facts use repeated icon / label / value div rows,
    // not semantic tables. Scope this adapter to their observed row component.
    if (new URL(meta.url).hostname === 'ondo.finance') {
      $('div.MuiBox-root.css-1rvclbr').each((_, row) => {
        const children = $(row).children()
        if (children.length === 3 && children.eq(0).is('svg') && children.eq(1).is('p') && children.eq(2).is('div'))
          addRow(1, [children.eq(1).text(), children.eq(2).text()])
      })
    }
    $('br,p,div,section,h1,h2,h3,li,tr').append('\n')
    sections = [{ page: 1, text: $('body').text().replace(/[ \t]+/g, ' ').trim() }]
  }
  if (!sections.some(s => s.text.trim())) throw new Error('source_empty')
  return SourceSchema.parse({ ...meta, contentHash: sha256(bytes), sections, rows })
}
/** Trusted offline operator only. Never accept filesystem paths from a route or model. */
export async function localSource(path: string, meta: Parameters<typeof extractSource>[1], kind: 'html' | 'pdf') {
  return extractSource(await readFile(path), meta, kind)
}
/** Exact public URL allowlist is operator configuration, never request/model input. Redirects are refused. */
export async function fetchSource(url: string, sourceId: string, allowedUrls: readonly string[]): Promise<Source> {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !allowedUrls.includes(url)) throw new Error('source_not_allowed')
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) })
  if (!response.ok || !response.body) throw new Error('source_fetch_failed')
  const type = response.headers.get('content-type') ?? ''
  if (!/application\/pdf|text\/html/.test(type)) throw new Error('source_type_unsupported')
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break
      size += part.value.length
      if (size > MAX_SOURCE_BYTES) throw new Error('source_too_large')
      chunks.push(part.value)
    }
  } finally { await reader.cancel() }
  return extractSource(Buffer.concat(chunks), { sourceId, url, fetchedAt: new Date().toISOString() }, type.includes('pdf') ? 'pdf' : 'html')
}

/** Immutable content-addressed snapshots. Directory is trusted operator configuration, never HTTP input. */
export async function storeSource(directory: string, bytes: Uint8Array, meta: Parameters<typeof extractSource>[1], kind: 'html' | 'pdf') {
  const source = await extractSource(bytes, meta, kind)
  const serialized = JSON.stringify(source)
  const snapshotId = sha256(serialized).slice(2)
  await mkdir(directory, { recursive: true })
  // Exclusive writes: a duplicate must be read/verified, never silently overwrite stored evidence.
  await writeFile(join(directory, `${snapshotId}.raw`), bytes, { flag: 'wx' })
  await writeFile(join(directory, `${snapshotId}.json`), serialized, { flag: 'wx' })
  return { source, snapshotId }
}
export async function readStoredSource(directory: string, snapshotId: string) {
  if (!/^[a-f0-9]{64}$/.test(snapshotId)) throw new Error('invalid_snapshot_id')
  const serialized = await readFile(join(directory, `${snapshotId}.json`), 'utf8')
  if (sha256(serialized).slice(2) !== snapshotId) throw new Error('snapshot_hash_mismatch')
  const source = SourceSchema.parse(JSON.parse(serialized))
  if (sha256(await readFile(join(directory, `${snapshotId}.raw`))) !== source.contentHash) throw new Error('source_hash_mismatch')
  return source
}
