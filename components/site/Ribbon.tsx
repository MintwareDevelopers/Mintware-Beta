'use client'
// The brand ribbon: a still line that opens into flowing blue and coral. Drawn on a canvas, paused off screen,
// and a single still frame for anyone who prefers less motion.
import { useEffect, useRef } from 'react'

const COLORS = [[31, 56, 224], [39, 70, 255], [63, 107, 255], [106, 165, 255], [156, 199, 255], [214, 232, 255], [255, 226, 214], [255, 178, 150], [255, 152, 118]]
const BANDS = 76, POINTS = 88
const smooth = (a: number, b: number, v: number) => { const x = Math.max(0, Math.min(1, (v - a) / (b - a))); return x * x * (3 - 2 * x) }

/** `band` is the phone layout: its own full-width strip that opens up across the whole screen, instead of the
 *  desktop sweep that rises behind the headline. */
export function Ribbon({ className = '', variant = 'hero' }: { className?: string; variant?: 'hero' | 'band' }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current, x = c?.getContext('2d')
    if (!c || !x) return
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    let W = 0, H = 0, raf = 0, shown = true
    const fit = () => { const d = Math.min(2, devicePixelRatio || 1); W = c.clientWidth; H = c.clientHeight; c.width = W * d; c.height = H * d; x.setTransform(d, 0, 0, d, 0, 0) }
    const paint = (T: number) => {
      if (c.clientWidth !== W || c.clientHeight !== H) fit()
      const mob = W < 720, t = 0.9 + 1.5 * Math.sin(T / 4200)
      const f = variant === 'band'
        // Starts as the still line on the left, then fans out to fill the strip by the right edge.
        ? (u: number, v: number) => { const s = smooth(0.02, 0.7, v), b = H * (0.74 - 0.2 * s); return b + (u - 0.5) * 4 + s * (H * 0.08 * Math.sin(3 * v + t * 0.42 + u * 1.3) + (u - 0.5) * H * 0.68 * Math.cos(2.4 * v - t * 0.3 + u * 1.1 - 1.2)) }
        : (u: number, v: number) => { const s = smooth(mob ? 0.1 : 0.26, mob ? 0.62 : 0.74, v), b = H * ((mob ? 0.8 : 0.779) - (mob ? 0.06 : 0.31) * s); return b + (u - 0.5) * 5 + s * (H * 0.1 * Math.sin(3 * v + t * 0.42 + u * 1.3) + (u - 0.5) * H * (mob ? 0.3 : 0.62) * Math.cos(2.7 * v - t * 0.3 + u * 1.1 - 1.2)) }
      x.clearRect(0, 0, W, H)
      for (let i = 0; i < BANDS; i++) {
        const u = i / BANDS, n = (i + 1.35) / BANDS, q = u * (COLORS.length - 1), a = COLORS[q | 0], z = COLORS[Math.min(COLORS.length - 1, (q | 0) + 1)], m = q % 1, g = x.createLinearGradient(0, 0, W, 0)
        for (let j = 0; j <= 9; j++) {
          const v = j / 9, w = ((f(n, v) - f(u, v)) * BANDS) / H, L = Math.max(u > 0.66 ? 0 : -0.26, Math.min(0.24, w * 0.34 - 0.06)), o = 0.28 + 0.66 * smooth(0.12, 0.6, v)
          g.addColorStop(v, `rgba(${a.map((k, e) => { const y = k + (z[e] - k) * m; return Math.round(L > 0 ? y + (255 - y) * L : y * (1 + L * 0.55) + (e === 2 ? 14 : 0)) }).join()},${o})`)
        }
        x.fillStyle = g; x.beginPath()
        for (let k = 0; k <= POINTS; k++) x.lineTo((k / POINTS) * W, f(u, k / POINTS))
        for (let k = POINTS; k >= 0; k--) x.lineTo((k / POINTS) * W, f(n, k / POINTS) + 0.8)
        x.fill()
      }
    }
    const loop = (T: number) => { if (shown) paint(T); raf = requestAnimationFrame(loop) }
    const io = new IntersectionObserver((e) => { shown = e[0].isIntersecting })
    io.observe(c); fit()
    if (still) paint(0); else raf = requestAnimationFrame(loop)
    const onSize = () => { if (still) paint(0) }
    addEventListener('resize', onSize)
    return () => { cancelAnimationFrame(raf); io.disconnect(); removeEventListener('resize', onSize) }
  }, [variant])
  return <canvas ref={ref} className={className} aria-hidden="true" />
}
