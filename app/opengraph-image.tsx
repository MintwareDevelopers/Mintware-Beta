import { ImageResponse } from 'next/og'

// Node.js runtime (not edge): the Vercel Edge Function bundle (Satori + resvg) has a 1 MB cap this route crossed on
// next 16.2; node functions don't. The image is pure CSS and inline SVG, no embedded assets.
export const runtime = 'nodejs'
export const alt = 'Mintware: every token deserves a market.'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

// The blue look: light ground, ink, cobalt, and the ribbon opening from a still line.
const GROUND = '#F6F8FF', INK = '#0B1440', INK2 = '#3B4674', COBALT = '#2746FF'
const BANDS = ['#1F38E0', '#2746FF', '#3F6BFF', '#5A86FF', '#6AA5FF', '#8DBBFF', '#B5D3FF', '#FFE2D6', '#FFC4AE', '#FFB296', '#FF9A78', '#FF8F6B']

export default async function OgImage() {
  const ribbon = BANDS.map((c, k) => {
    const u = k / (BANDS.length - 1), spread = u - 0.5
    const yEnd = 300 + spread * 520, yMid = 470 + spread * 120
    return { c, d: `M0 560 L260 560 C420 560 470 ${yMid} 600 ${(yMid + yEnd) / 2} S760 ${yEnd} 820 ${yEnd - 30}`, o: 0.55 + 0.45 * (1 - Math.abs(spread)) }
  })
  return new ImageResponse(
    (
      <div style={{ width: '100%', height: '100%', display: 'flex', background: GROUND, position: 'relative', fontFamily: 'system-ui, sans-serif' }}>
        <svg width="820" height="630" viewBox="0 0 820 630" style={{ position: 'absolute', right: 0, top: 0 }}>
          {ribbon.map((b) => <path key={b.c} d={b.d} fill="none" stroke={b.c} strokeWidth="14" strokeLinecap="round" opacity={b.o} />)}
        </svg>
        <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '68px 76px', width: '100%', position: 'relative' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            <svg width="52" height="52" viewBox="0 0 27 27"><rect width="27" height="27" rx="8" fill="#3350E8" /><path d="M7 19v-9l6.5 6 6.5-6v9" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round" /></svg>
            <span style={{ fontSize: 34, fontWeight: 700, letterSpacing: -1, color: INK }}>mintware</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', maxWidth: 760 }}>
            <div style={{ display: 'flex', flexDirection: 'column', fontSize: 92, fontWeight: 600, letterSpacing: -4, lineHeight: 0.98, color: INK }}>
              <span style={{ display: 'flex' }}>Every token</span>
              <span style={{ display: 'flex' }}>deserves</span>
              <span style={{ display: 'flex', color: COBALT }}>a market.</span>
            </div>
            <div style={{ display: 'flex', fontSize: 25, lineHeight: 1.4, color: INK2, marginTop: 26, width: 720 }}>Tokenizing makes a token. Liquidity makes it a market.</div>
          </div>
          <div style={{ display: 'flex', fontSize: 18, fontWeight: 600, color: INK2 }}>mintware.finance</div>
        </div>
      </div>
    ),
    { ...size },
  )
}
