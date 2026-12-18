// In-memory stand-in for the Supabase tables the universal distribution bridge touches. Test-only.
// Supports the query shapes the bridge uses (eq / is / not-is / order / limit / single, guarded update +
// select) and lets a test fail a chosen write once, to model a lost network write.
type Row = Record<string, any>
type Filter = (row: Row) => boolean

export type FakeBridgeDb = ReturnType<typeof fakeBridgeDb>

export function fakeBridgeDb(init: { epochs: Row[]; allocations?: Row[]; distributions?: Row[] }) {
  const tables: Record<string, Row[]> = {
    universal_reward_epochs: init.epochs.map(e => ({ published_at: null, ...e })),
    universal_reward_allocations: init.allocations ?? [],
    distributions: init.distributions ?? [],
    daily_payouts: [],
    campaigns: [],
  }
  /** Each entry fails the next matching write once: `${table}:${op}` or a predicate on (table, op, patch). */
  const failures: Array<(table: string, op: string, patch: Row) => boolean> = []
  let nextId = tables.distributions.length + 1

  function query(table: string) {
    const filters: Filter[] = []
    let op: 'select' | 'update' | 'delete' = 'select'
    let patch: Row = {}
    let orderKey: string | null = null
    let ascending = true
    let max = Infinity
    const run = () => {
      const rows = tables[table].filter(r => filters.every(f => f(r)))
      if (op === 'update') {
        if (failures.length) {
          const i = failures.findIndex(f => f(table, 'update', patch))
          if (i >= 0) { failures.splice(i, 1); return { data: null, error: { message: 'connection reset' } } }
        }
        rows.forEach(r => Object.assign(r, patch))
        return { data: rows.map(r => ({ ...r })), error: null }
      }
      if (op === 'delete') {
        tables[table] = tables[table].filter(r => !rows.includes(r))
        return { data: null, error: null }
      }
      let out = [...rows]
      if (orderKey) out.sort((a, b) => (a[orderKey!] > b[orderKey!] ? 1 : -1) * (ascending ? 1 : -1))
      return { data: out.slice(0, max).map(r => ({ ...r })), error: null }
    }
    const q: any = {
      select: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q },
      is: (k: string, v: unknown) => { filters.push(r => (r[k] ?? null) === v); return q },
      not: (k: string, _op: 'is', v: unknown) => { filters.push(r => (r[k] ?? null) !== v); return q },
      order: (k: string, o?: { ascending?: boolean }) => { orderKey = k; ascending = o?.ascending ?? true; return q },
      limit: (n: number) => { max = n; return q },
      single: async () => {
        const { data, error } = run()
        if (error) return { data: null, error }
        return data && data.length === 1 ? { data: data[0], error: null } : { data: null, error: { message: 'not single' } }
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
    }
    return {
      q,
      setOp(o: typeof op, p: Row = {}) { op = o; patch = p; return q },
    }
  }

  const client = {
    from(table: string) {
      if (!(table in tables)) throw new Error(`unexpected table ${table}`)
      return {
        select: () => query(table).q,
        update: (p: Row) => query(table).setOp('update', p),
        delete: () => query(table).setOp('delete'),
        upsert: async (rows: Row | Row[]) => {
          for (const row of Array.isArray(rows) ? rows : [rows]) tables[table].push({ ...row })
          return { error: null }
        },
        insert: (row: Row) => ({
          select: () => ({
            single: async () => {
              if (table === 'distributions' && tables.distributions.some(d => d.campaign_id === row.campaign_id && d.epoch_number === row.epoch_number)) {
                return { data: null, error: { message: 'duplicate key value violates unique constraint "distributions_campaign_epoch_uidx"' } }
              }
              const stored = { id: `dist-${nextId++}`, ...row }
              tables[table].push(stored)
              return { data: { ...stored }, error: null }
            },
          }),
        }),
      }
    },
  }
  return { client, tables, failNextUpdate: (pred: (table: string, op: string, patch: Row) => boolean) => failures.push(pred) }
}
