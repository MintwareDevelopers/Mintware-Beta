'use client'
// Every live market, read from the network, with links to check it yourself on the explorer.
import Link from 'next/link'
import { useMarkets, dollars, marketHref } from '@/components/earn/useEarn'
import { TokenDot } from '@/components/earn/ui'
import { marketChain } from '@/lib/chains/marketChains'
import { pairSymbols, tokenName } from '@/lib/earn/labels'

const ink3 = { color: 'var(--mw-ink-3)' }
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

export function ProofMarkets() {
  const m = useMarkets()
  if (m.state === 'loading') return <p className="ew-card p-6 mt-8" style={ink3}>Reading the markets from the network…</p>
  if (m.state === 'failed') return <p className="ew-card p-6 mt-8" style={ink3}>The markets can’t be read right now. Try again in a moment.</p>
  return (
    <div className="ew-card mt-8 px-6 max-sm:px-4">
      <div className="grid gap-x-5 py-3 text-[13px] font-medium max-lg:hidden grid-cols-[minmax(0,1.4fr)_1fr_1fr_1.1fr_auto]" style={ink3}><span>Market</span><span>Test money inside</span><span>Earns from</span><span>Contract</span><span /></div>
      {m.data.map((x) => {
        const [b] = pairSymbols(x.pairLabel), chain = marketChain(x.chainId)
        return (
          <div key={x.engineAddress} className="grid items-center gap-x-5 gap-y-2 py-4 grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_1fr_1fr_1.1fr_auto]" style={{ borderTop: '1px solid #E0E6F6' }}>
            <span className="flex items-center gap-3 max-lg:col-span-2"><TokenDot symbol={b} size={40} /><span><b className="font-semibold">{tokenName(b)}</b><small className="block text-[13.5px]" style={ink3}>{chain?.name ?? `Network ${x.chainId}`}</small></span></span>
            <b className="font-semibold">{x.navQuote == null ? 'Unavailable' : dollars(x.navQuote)}</b>
            <span className="text-[14.5px]">{x.lending && x.lending !== 'unknown' ? `Fees and lending (${x.lending.venue})` : 'Trading fees'}</span>
            {chain ? <a href={`${chain.explorer}/address/${x.engineAddress}`} target="_blank" rel="noreferrer" className="font-mono text-[14px] underline" style={{ color: '#1F3BE0' }}>{short(x.engineAddress)}<span className="sr-only"> (opens the explorer)</span></a> : <span className="font-mono text-[14px]">{short(x.engineAddress)}</span>}
            <Link href={marketHref(x.poolAddress, x.pairLabel)} className="ew-btn-2 !min-h-[38px] !px-4 !text-[14px]">Open</Link>
          </div>
        )
      })}
    </div>
  )
}
