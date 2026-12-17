'use client'
// The one move in progress, shared across pages so its status can follow someone around the app. Memory only:
// a reload forgets it, and the chain and the Activity page stay the record of what happened.
import { useSyncExternalStore } from 'react'

export type JobPhase = 'wallet' | 'sending' | 'late' | 'done' | 'problem'
export type Job = { id: number; kind: 'in' | 'out'; label: string; market: string; href: string; phase: JobPhase; title?: string; seen?: boolean }

let job: Job | null = null
let seq = 0
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())

export const jobStore = {
  start(j: Omit<Job, 'id'>) { job = { ...j, id: ++seq }; emit(); return job.id },
  set(id: number, patch: Partial<Job>) { if (job?.id === id) { job = { ...job, ...patch }; emit() } },
  clear(id?: number) { if (job && (id === undefined || job.id === id)) { job = null; emit() } },
  get: () => job,
}
export const isMoving = (j: Job | null) => !!j && (j.phase === 'wallet' || j.phase === 'sending' || j.phase === 'late')
export function useJob(): Job | null {
  return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => job, () => null)
}
