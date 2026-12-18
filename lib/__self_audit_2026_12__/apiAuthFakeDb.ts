// Minimal in-memory stand-in for the subset of the supabase-js query builder these routes use.
// Test helper only (self-audit 2026-12, api-auth). Supports: select/eq/order/limit/maybeSingle/single,
// insert (unique-key 23505), upsert (onConflict, ignoreDuplicates), update().eq()...
type Row = Record<string, unknown>

export function fakeDb(uniques: Record<string, string[]> = {}) {
  const tables: Record<string, Row[]> = {}
  const t = (name: string) => (tables[name] ??= [])

  function query(table: string) {
    const filters: Array<(r: Row) => boolean> = []
    let mode: 'select' | 'update' = 'select'
    let patch: Row = {}
    const run = () => t(table).filter((r) => filters.every((f) => f(r)))
    const b: Record<string, unknown> = {
      select: () => b,
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b },
      order: () => b,
      limit: () => b,
      in: (k: string, vs: unknown[]) => { filters.push((r) => vs.includes(r[k])); return b },
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      single: async () => { const r = run(); return r.length === 1 ? { data: r[0], error: null } : { data: null, error: { message: 'not single', code: 'PGRST116' } } },
      update: (p: Row) => { mode = 'update'; patch = p; return b },
      insert: (row: Row) => {
        const keys = uniques[table] ?? []
        for (const k of keys) if (t(table).some((r) => r[k] === row[k])) return Promise.resolve({ error: { code: '23505', message: 'dup' } })
        t(table).push({ ...row }); return Promise.resolve({ error: null })
      },
      upsert: (row: Row, opts: { onConflict?: string; ignoreDuplicates?: boolean } = {}) => {
        const k = opts.onConflict
        const hit = k ? t(table).find((r) => r[k] === row[k]) : undefined
        if (hit) { if (!opts.ignoreDuplicates) Object.assign(hit, row) } else t(table).push({ ...row })
        return Promise.resolve({ error: null })
      },
      then: (resolve: (v: unknown) => void) => {
        if (mode === 'update') { for (const r of run()) Object.assign(r, patch); resolve({ error: null }) }
        else resolve({ data: run(), error: null })
      },
    }
    return b
  }
  return { tables, client: { from: (name: string) => query(name) } }
}
