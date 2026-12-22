'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { MintwareLogo } from '@/components/ui2/MintwareLogo'
import { isAppShellPath } from '@/components/web2/AppShell'

const COLS: [string, [string, string][]][] = [
  ['Products', [['/app/markets', 'Earn'], ['/app/swap', 'Swap'], ['/app/portfolio', 'Portfolio'], ['/app/rwas', 'Real-world assets']]],
  ['Issuers', [['/issuers', 'Bring an asset'], ['/rwas', 'Why RWA markets'], ['/app/rwas#wrapping', 'How RWA markets work']]],
  ['Learn', [['/docs', 'Docs'], ['/proof', 'Proof on the network'], ['/audit', 'Security & audits'], ['/the-math', 'The maths'], ['/agents', 'Agents']]],
  ['Company', [['https://x.com/Mintware_Fi', 'Follow us on X'], ['/legal', 'Legal'], ['/risk-disclosures', 'Risks'], ['/terms', 'Terms'], ['/privacy', 'Privacy']]],
]
export function MwFooter() {
  const pathname = usePathname()
  if (isAppShellPath(pathname) || pathname === '/app/start') return null
  return (
    <footer className="mx-3 max-sm:mx-2 mb-3 mt-20 rounded-[30px] overflow-hidden px-[clamp(22px,4vw,64px)] pt-14 pb-[clamp(22px,3.4vw,48px)]" style={{ background: 'linear-gradient(180deg,#EAF0FF,#F9FAFF 55%,#FFF1EB)', color: 'var(--mw-ink)' }}>
      <div className="mx-auto max-w-[1216px]">
        <div className="grid gap-9 grid-cols-2 min-[900px]:grid-cols-[1.7fr_repeat(4,1fr)]">
          <div className="max-[899px]:col-span-2"><p className="font-display text-[clamp(30px,3.4vw,40px)] leading-[1.05] max-w-[9ch] max-[899px]:max-w-none">Put your tokens to work</p><Link href="/app/start" className="ew-btn mt-5">Get started</Link></div>
          {COLS.map(([h, ls]) => <nav key={h} aria-label={h}><b className="font-semibold text-[16px]">{h}</b><ul className="list-none p-0 m-0 mt-2">{ls.map(([href, t]) => <li key={href}><Link href={href} className="inline-flex items-center min-h-[38px] text-[16px] no-underline hover:!text-[#1F3BE0]" style={{ color: 'var(--mw-ink-2)' }}>{t}</Link></li>)}</ul></nav>)}
        </div>
        <p className="mt-11 text-[14.5px] leading-[1.6] max-w-[95ch]" style={{ color: 'var(--mw-ink-3)' }}>Mintware provides software. It isn’t a bank, broker or adviser, and nothing here is an offer or advice. Earning runs on test networks with test money, and the contracts haven’t had an outside security audit. Swapping uses real tokens on live networks. Token prices can fall, software can fail, and getting out can take longer than expected.</p>
        <div className="mt-9"><MintwareLogo gradient height="auto" className="!w-full" /></div>
      </div>
    </footer>
  )
}
