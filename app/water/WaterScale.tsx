'use client'

import { useEffect, useRef, useState, type ReactNode } from 'react'

// The Water Bible is laid out as fixed 8.5 × 11 in pages (816 px wide). On screens narrower than a page,
// scale the whole stack down to fit instead of reflowing it, so it reads exactly like the PDF.
const PAGE_PX = 816

export function WaterScale({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => setScale(Math.min(1, el.clientWidth / PAGE_PX))
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    <div ref={ref} className="w-full">
      <div style={{ zoom: scale }}>{children}</div>
    </div>
  )
}
