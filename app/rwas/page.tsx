import { LiveChain } from '@/components/earn/LiveChain'
import { ExitPanels } from '@/components/site/HomeVisuals'
import { Band, Btn, Btn2, ink2, ink3, Points, Section, SiteHero, SitePage } from '@/components/site/Kit'

export const metadata = { title: 'Real-world assets · Mintware', description: 'Real assets, finally liquid. Tokenizing makes an asset divisible; a market makes it tradeable.' }

// What exists today, said plainly: the property is a fictional demo on a test network; the rest is next.
const ASSETS: [string, string, string, boolean][] = [
  ['Property', 'A fictional building, wrapped on a test network. You can click through every step; trading isn’t switched on.', 'Test network', true],
  ['Stock Tokens', 'Tokens that follow a share price. They already trade on Robinhood Chain; giving them deep markets here is next.', 'Next', false],
  ['Gold', 'A token that follows the price of gold, with its own market.', 'Next', false],
]

export default function RwasPage() {
  return (
    <SitePage active="rwas">
      <SiteHero
        tag="Real-world assets"
        title={<>Real assets, finally liquid</>}
        lede="Tokenizing a building or a share makes it divisible. A market makes it tradeable. Mintware gives each real asset its own market, with the way out shown before you start."
        actions={<><Btn href="/app/rwas">Browse real-world assets</Btn><Btn2 href="/issuers">Bring an asset</Btn2></>}
        aside={
          <div className="ew-card p-6 grid gap-3">
            {ASSETS.map(([t, d, tag, now]) => (
              <div key={t} className="rounded-[18px] p-5" style={{ background: now ? '#E9EEFD' : '#F6F8FF' }}>
                <div className="flex justify-between items-center gap-3"><b className="font-semibold text-[18px]">{t}</b><span className="text-[12.5px] font-semibold rounded-[7px] px-2 py-0.5" style={now ? { background: '#2746FF', color: '#fff' } : { background: '#fff', color: 'var(--mw-ink-3)' }}>{tag}</span></div>
                <p className="text-[14.5px] leading-[1.5] mt-1.5" style={ink2}>{d}</p>
              </div>
            ))}
          </div>
        }
      />

      <Section title="Tokenized isn’t the same as tradeable" lede="Plenty of real assets have been turned into tokens. Most of them sit there, because nobody built the market around them.">
        <Points items={[
          ['A market comes with each asset', 'Every real asset gets its own market, with rules that fit it, instead of being thrown into a shared pool.'],
          ['Holders build it and earn', 'The people who believe in the asset provide its market, and share the fees every trade pays.'],
          ['The way out is shown first', 'How and when you can get your money back is on the page before you put anything in.'],
        ]} />
      </Section>

      <Section title="Stock Tokens already trade" lede="Real share-price tokens change hands on Robinhood Chain right now. This is the kind of asset Mintware is built to give deeper markets.">
        <div className="mt-8"><LiveChain compact /></div>
        <p className="mt-2 text-[14px]" style={ink3}>Stock Tokens aren’t offered to US persons, and are restricted in Canada, the UK and Switzerland.</p>
      </Section>

      <Section title="Getting out, before getting in" lede="Real assets can’t always pay out the same day. So every market says how its exit works, and pays what it can when it can’t pay everything at once.">
        <ExitPanels />
      </Section>

      <Band title="See it with a building" lede="Walk through a wrapped property on a test network: the asset, the paperwork, the market and the way out." aside={<Btn href="/app/rwas/wcp7" light>Open the example parcel</Btn>} />
    </SitePage>
  )
}
