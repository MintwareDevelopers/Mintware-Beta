'use client'
// The small status that follows a move around the app, so leaving the page never means losing track of it.
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect } from 'react'
import { jobStore, useJob } from './job'
import { Spinner, Tick } from './ui'

export function StatusPill() {
  const job = useJob()
  const path = usePathname() ?? ''
  const here = !!job && decodeURIComponent(path) === decodeURIComponent(job.href.split('?')[0])
  useEffect(() => {
    if (!job || job.phase !== 'done') return
    const t = setTimeout(() => jobStore.clear(job.id), here ? 0 : 8000)
    return () => clearTimeout(t)
  }, [job, here])
  if (!job || here) return null
  const isIn = job.kind === 'in'
  const text = job.phase === 'done' ? (isIn ? `${job.market} is working` : `${job.market} is back in your wallet`)
    : job.phase === 'problem' ? `${job.title ?? 'That didn’t go through'}. Your money is still with you.`
    : job.phase === 'late' ? 'Taking longer than usual. Please don’t send it again.'
    : isIn ? `Putting ${job.label} to work in ${job.market}` : `Taking out ${job.label} from ${job.market}`
  return (
    <div role="status" className="ew-in fixed left-1/2 -translate-x-1/2 bottom-6 max-md:bottom-[92px] z-[220] flex items-center gap-3 min-h-[56px] pl-4 pr-2 py-1.5 rounded-[18px] bg-white w-max max-w-[calc(100vw-24px)] text-[15px]" style={{ boxShadow: '0 24px 54px -18px rgba(26,47,176,.65),0 0 0 1px #DFE6FA' }}>
      {job.phase === 'done' ? <span className="w-6 h-6 rounded-full grid place-items-center text-white shrink-0" style={{ background: '#2746FF' }}><Tick /></span>
        : job.phase === 'problem' ? <span className="w-6 h-6 rounded-full grid place-items-center font-bold shrink-0" style={{ background: '#FF8F6B', color: '#3D1202' }}>!</span> : <Spinner />}
      <span>{text}</span>
      <Link href={job.href} onClick={() => { if (job.phase === 'problem') jobStore.clear(job.id) }} className="min-h-[44px] px-3 rounded-[11px] inline-flex items-center font-semibold no-underline hover:bg-[#F1F4FD]" style={{ color: '#2746FF' }}>{job.phase === 'done' ? 'See it' : 'View'}</Link>
    </div>
  )
}
