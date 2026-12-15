import { canonicalJson } from '../canonical'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, writeFile, readdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { TaskMutationSchema, TaskSnapshotSchema, type TaskSnapshot } from '../tasks'
import type { createTaskRepository } from '../taskRepository'
import type { Prepared } from './execute'
export const json = (v: unknown) =>
  JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x))
export const digest = (v: unknown) => createHash('sha256').update(canonicalJson(v)).digest('hex')
export const directory = 'tmp/agentic-ops'
export type LocalTask = {
  id: string
  snapshotHash: string
  transaction: Prepared
  task: TaskSnapshot
}
const tenantId = '00000000-0000-4000-8000-000000000015'
/** Local task projection uses the existing strict approval schema. It is never a signing authority.
 * A connected authenticated repository may consume the identical create/cancel mutation; this local
 * review mode deliberately does not call an ambient Supabase or write a remote migration. */
export function taskRequest(transaction: Prepared, snapshotHash: string) {
  return TaskMutationSchema.parse({
    operation: 'create',
    expectedRevision: 0,
    plan: {
      action: 'prepare_issuer_package',
      assetId: `ops:${transaction.to.toLowerCase()}`,
      assetVersion: 1,
      chainId: transaction.chainId,
      inputDigest: digest({ transaction, snapshotHash }),
      templateVersion: 'ops-v1',
      policyVersion: 'preparation-v1',
      expiresAt: transaction.expiresAt,
      executable: false,
    },
  })
}
export async function createConnectedTask(
  repository: ReturnType<typeof createTaskRepository>,
  credentials: { accessToken: string; wallet: string },
  scope: { tenantId: string; taskId: string },
  transaction: Prepared,
  snapshotHash: string,
) {
  return repository.mutate(credentials, scope, taskRequest(transaction, snapshotHash))
}
export class OpsStore {
  // On Vercel the only allowed local store is per-invocation scratch (the supervisor's mkdtemp root,
  // deleted after the run). Durable agent state there must use the hosted journal.
  constructor(readonly root = directory, options: { scratch?: boolean } = {}) {
    if (process.env.VERCEL && !options.scratch) throw Error('local_agentic_store_unavailable_on_vercel')
  }
  async init() {
    await mkdir(join(this.root, 'tasks'), { recursive: true, mode: 0o700 })
  }
  async append(event: unknown) {
    await this.init()
    const file = await open(join(this.root, 'cycles.jsonl'), 'a', 0o600)
    try {
      await file.write(`${json(event)}\n`)
      await file.sync()
    } finally {
      await file.close()
    }
  }
  async lock(key: string) {
    await this.init()
    const path = join(this.root, `${digest(key)}.lock`)
    const file = await open(path, 'wx', 0o600).catch((error) => {
      if (error.code !== 'EEXIST') throw error
      throw Error('cycle_locked_manual_recovery_required')
    })
    return async () => {
      await file.close()
      await unlink(path)
    }
  }
  async claim(key: string) {
    const file = await open(join(this.root, `${digest(key)}.claim`), 'wx', 0o600).catch((error) => {
      if (error.code === 'EEXIST') return null
      throw error
    })
    if (!file) return false
    try {
      await file.write('reserved-before-simulation\n')
      await file.sync()
    } finally {
      await file.close()
    }
    return true
  }
  async tasks(): Promise<LocalTask[]> {
    await this.init()
    return Promise.all(
      (await readdir(join(this.root, 'tasks')))
        .filter((n) => n.endsWith('.json'))
        .map(async (n) => {
          const value = JSON.parse(await readFile(join(this.root, 'tasks', n), 'utf8'))
          value.task = TaskSnapshotSchema.parse(value.task)
          return value
        }),
    )
  }
  private async save(task: LocalTask) {
    const path = join(this.root, 'tasks', `${task.id}.json`)
    await writeFile(`${path}.tmp`, json(task), { mode: 0o600 })
    await rename(`${path}.tmp`, path)
  }
  async prepare(transaction: Prepared, snapshotHash: string) {
    const request = taskRequest(transaction, snapshotHash)
    if (request.operation !== 'create') throw Error('create_required')
    const id = randomUUID()
    const now = new Date().toISOString()
    const plan = request.plan
    const task = TaskSnapshotSchema.parse({
      tenant_id: tenantId,
      task_id: id,
      principal: transaction.from.toLowerCase(),
      state: 'awaiting_approval',
      revision: 1,
      plan_version: 1,
      fence: 0,
      lease_until: null,
      worker_id: null,
      plan,
      plan_digest: digest(plan),
      attempt_id: null,
      approvals: [],
      events: [{ revision: 1, kind: 'create', planVersion: 1, fence: 0, createdAt: now }],
      result: null,
    })
    await this.save({ id, snapshotHash, transaction, task })
    await this.append({ kind: 'task_created', id, snapshotHash, transaction })
    return id
  }
  async invalidate(chainId: number, engine: string, snapshotHash: string, now: number) {
    const ids: string[] = []
    for (const item of await this.tasks()) {
      if (
        item.transaction.chainId !== chainId ||
        item.transaction.to.toLowerCase() !== engine.toLowerCase() ||
        item.task.state === 'canceled'
      )
        continue
      if (item.snapshotHash === snapshotHash && Date.parse(item.transaction.expiresAt) > now)
        continue
      TaskMutationSchema.parse({ operation: 'cancel', expectedRevision: item.task.revision })
      item.task.state = 'canceled'
      item.task.revision++
      item.task.events.push({
        revision: item.task.revision,
        kind: 'cancel',
        planVersion: 1,
        fence: 0,
        createdAt: new Date(now).toISOString(),
      })
      await this.save(item)
      ids.push(item.id)
      await this.append({ kind: 'task_invalidated', id: item.id, snapshotHash })
    }
    return ids
  }
  async entries(): Promise<Record<string, unknown>[]> {
    try {
      return (await readFile(join(this.root, 'cycles.jsonl'), 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
}
