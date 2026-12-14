/** The supervisor's journal boundary; execution tasks remain in the local OpsStore. */
export type JournalRead = { latestRuns?: number; since?: string }
export interface SupervisorStore {
  readonly root: string
  readonly backend?: 'local' | 'supabase'
  append(event: unknown): Promise<void>
  entries(options?: JournalRead): Promise<Record<string, unknown>[]>
  lock(key: string): Promise<() => Promise<void>>
}
