'use client'
// Search: pages, things to do, and plain answers. Opens with ⌘K / Ctrl+K or any Search button (the `mw:search` event).
import { useCallback, useEffect, useState } from 'react'
import { Command } from 'cmdk'
import { useRouter } from 'next/navigation'
import { useMintwareIdentity } from '@/lib/web3/useMintwareIdentity'
import { pairSymbols, tokenName } from '@/lib/earn/labels'
import { marketHref } from '@/components/earn/useEarn'
import type { LiveMarket } from '@/app/api/gateway/markets/route'

const DO: [string, string, string][] = [
  ['Take money out', 'Choose what, and how much', '/app/portfolio'], ['Swap tokens', 'Real money, on live networks', '/app/swap'],
  ['See my portfolio', 'What’s working and what’s sitting still', '/app/portfolio'], ['See my activity', 'Everything you did here', '/app/activity'],
  ['Get started', 'Three short steps', '/app/start'], ['Bring an asset', 'For companies with a token', '/issuers'],
]
const PAGES: [string, string][] = [['Market', '/app/markets'], ['Real-world assets', '/app/rwas'], ['How RWA markets work', '/app/rwas#wrapping'], ['Invite someone', '/app/portfolio?tab=invite'], ['Docs', '/docs'], ['Risks', '/risk-disclosures'], ['Proof on the network', '/proof'], ['Team', '/app/org']]
const ASK: [string, string][] = [
  ['How do I get my money out?', 'Open what you have, choose Take out, and say how much. You can do it any time. You get some of each token in the market. If it can’t pay all of it at once, you’re paid part and keep the rest.'],
  ['Where do the earnings come from?', 'From the fees people pay when they swap in a market. Each market’s page says what it earns from today, including whether it lends out dollars it isn’t using.'],
  ['Can I lose money?', 'Earning uses test money, so nothing real. With real tokens, yes: prices can fall and software can fail. Swapping already uses real money.'],
  ['Is this real money?', 'Earning isn’t: it runs on test networks with test money. The swap page is.'],
]
export function CommandPalette() {
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [answer, setAnswer] = useState<[string, string] | null>(null), [markets, setMarkets] = useState<LiveMarket[]>([])
  const router = useRouter(), { isConnected, disconnect } = useMintwareIdentity()
  useEffect(() => {
    const show = () => { setQ(''); setAnswer(null); setOpen(true) }
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => { if (!o) { setQ(''); setAnswer(null) } return !o }) }
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mw:search', show); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mw:search', show); document.removeEventListener('keydown', key) }
  }, [])
  useEffect(() => {
    if (!open || markets.length) return
    fetch('/api/gateway/markets').then((r) => r.json()).then((d) => { if (d?.success) setMarkets(d.markets) }).catch(() => {})
  }, [open, markets.length])
  const go = useCallback((href: string) => { setOpen(false); router.push(href) }, [router])
  if (!open) return null
  const Row = ({ t, d, run, v }: { t: string; d?: string; run: () => void; v?: string }) => <Command.Item value={v ?? `${t} ${d ?? ''}`} onSelect={run}><span><b className="font-semibold text-[15px]">{t}</b>{d && <small className="block text-[13.5px]" style={{ color: 'var(--mw-ink-3)' }}>{d}</small>}</span></Command.Item>
  return (
    <div className="cmdk-overlay" onClick={() => setOpen(false)}>
      <Command className="cmdk-dialog" onClick={(e) => e.stopPropagation()} label="Search">
        <div className="cmdk-input-wrap"><Command.Input placeholder="Search, or type what you want to do" autoFocus value={q} onValueChange={(v) => { setQ(v); setAnswer(null) }} /></div>
        {answer && <div role="status" className="mx-3 mt-3 rounded-[15px] p-4 text-[15px] leading-[1.55]" style={{ background: 'var(--mw-pale)' }}><b className="font-semibold">{answer[0]}</b><br />{answer[1]}</div>}
        <Command.List>
          <Command.Empty>Nothing matches. Try “earn”, “swap” or “take out”.</Command.Empty>
          {markets.length > 0 && <Command.Group heading="Earn">{markets.map((m) => { const n = tokenName(pairSymbols(m.pairLabel)[0]); return <Row key={`${m.chainId}${m.poolAddress}`} t={`Earn with ${n}`} d={m.lending && m.lending !== 'unknown' ? 'Trading fees and lending, test money' : 'Share the trading fees, test money'} run={() => go(marketHref(m.poolAddress, m.pairLabel))} /> })}</Command.Group>}
          <Command.Group heading="Do something">{DO.map(([t, d, h]) => <Row key={t} t={t} d={d} run={() => go(h)} />)}{isConnected && <Row t="Disconnect my wallet" run={() => { setOpen(false); disconnect(); router.push('/') }} />}</Command.Group>
          <Command.Group heading="Ask">{ASK.map((a) => <Row key={a[0]} t={a[0]} v={a.join(' ')} run={() => setAnswer(a)} />)}</Command.Group>
          <Command.Group heading="Pages">{PAGES.map(([t, h]) => <Row key={h} t={t} run={() => go(h)} />)}</Command.Group>
        </Command.List>
        <div className="cmdk-footer"><span>↑ ↓ to move</span><span>Enter to open</span><span>Esc to close</span></div>
      </Command>
    </div>
  )
}
