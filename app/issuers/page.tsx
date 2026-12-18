import { WaitlistForm } from '@/components/marketing/WaitlistForm'
import { GlassCube } from '@/components/site/HomeVisuals'
import { impactPct } from '@/lib/earn/depth'
import { Band, Btn, Btn2, ink2, ink3, PALE, Points, Section, SiteHero, SitePage, Steps } from '@/components/site/Kit'

export const metadata = { title: 'For asset owners · Mintware', description: 'Bring a real asset. Leave with a market. Tokenizing makes a token; Mintware gives it a market people can trade.' }

// Renting depth vs owning it. Deliberately qualitative: no invented spreads or costs.
const COMPARE: [string, string, string][] = [
  ['Who provides the depth', 'A hired market maker, with your tokens on loan', 'Your own holders, with their own money'],
  ['Who earns the trading fees', 'The market maker', 'The people who built the market'],
  ['When it ends', 'When the contract does, all at once', 'One holder at a time, whenever each chooses'],
  ['What anyone can check', 'Very little', 'Every position, on the network'],
]
const pct = (v: number) => (v >= 10 ? v.toFixed(0) : v >= 1 ? v.toFixed(1) : v.toFixed(2))

export default function IssuersPage() {
  const thin = impactPct(10_000, 'sell'), deep = impactPct(10_000_000, 'sell')
  return (
    <SitePage active="issuers">
      <SiteHero
        tag="For asset owners"
        title={<>Bring a real asset. Leave with a market.</>}
        lede="Tokenizing makes a token. Mintware gives it a market people can trade, with depth from your own holders instead of a rented market maker."
        actions={<><Btn href="#talk">Bring your asset</Btn><Btn2 href="/app/rwas">See the asset markets</Btn2>{process.env.AGENTIC_WRAP_UI_ENABLED === 'true' && <Btn2 href="/app/rwas/issue">Wrap a token on testnet</Btn2>}</>}
        aside={<div className="ew-vivid p-6 grid place-items-center min-h-[380px]" style={{ background: 'radial-gradient(70% 80% at 100% 110%,#FFB59B88,transparent 70%),var(--mw-vivid)' }}><GlassCube className="w-full max-w-[420px]" /></div>}
      />

      <Section title="A thin market makes a good asset look bad" lede="Wide spreads scare off buyers, and one sale moves the price. Holders who can’t get out at a fair price stop trusting the token.">
        <div className="grid gap-4 mt-9 min-[860px]:grid-cols-2">
          <div className="ew-card p-7">
            <small className="text-[14px]" style={ink3}>A $10,000 market</small>
            <p className="font-display text-[clamp(44px,5vw,64px)] leading-[1.05] mt-1" style={{ color: '#C2410C' }}>−{pct(thin)}%</p>
            <p className="text-[16px] mt-1" style={ink2}>when someone sells $1,000</p>
            <div className="h-3 rounded-[8px] mt-5 overflow-hidden" style={{ background: '#F1F4FD' }}><i className="block h-full rounded-[8px]" style={{ width: `${Math.min(100, thin * 2.2)}%`, background: '#FF8F6B' }} /></div>
          </div>
          <div className="ew-card p-7">
            <small className="text-[14px]" style={ink3}>A $10 million market</small>
            <p className="font-display text-[clamp(44px,5vw,64px)] leading-[1.05] mt-1" style={{ color: '#1F3BE0' }}>−{pct(deep)}%</p>
            <p className="text-[16px] mt-1" style={ink2}>for the same sale</p>
            <div className="h-3 rounded-[8px] mt-5 overflow-hidden" style={{ background: '#F1F4FD' }}><i className="block h-full rounded-[8px]" style={{ width: '2%', background: '#2746FF' }} /></div>
          </div>
        </div>
        <p className="mt-3 text-[14px]" style={ink3}>For a simple market split evenly between dollars and the token.</p>
      </Section>

      <Section title="Rent depth, or let your holders own it" lede="Most issuers hire a market maker and hope the depth outlasts the contract. Mintware turns the people who already believe in your asset into its market.">
        <div className="grid gap-4 mt-9 min-[900px]:grid-cols-2">
          <div className="rounded-[22px] p-7" style={{ background: PALE }}>
            <b className="font-semibold text-[18px]" style={ink2}>A rented market maker</b>
            {COMPARE.map(([k, a]) => <p key={k} className="grid grid-cols-[1fr_1.2fr] gap-3 py-3.5 text-[15.5px]" style={{ borderTop: '1px solid #D6DEF6' }}><span style={ink3}>{k}</span><span style={ink2}>{a}</span></p>)}
          </div>
          <div className="ew-card p-7" style={{ boxShadow: '0 0 0 2px #2746FF, var(--mw-card)' }}>
            <div className="flex justify-between items-center"><b className="font-semibold text-[18px]">Your holders as the market</b><span className="text-[13px] font-semibold rounded-[7px] px-2.5 py-1 text-white" style={{ background: '#2746FF' }}>Mintware</span></div>
            {COMPARE.map(([k, , b]) => <p key={k} className="grid grid-cols-[1fr_1.2fr] gap-3 py-3.5 text-[15.5px]" style={{ borderTop: '1px solid #E0E6F6' }}><span style={ink3}>{k}</span><span className="font-medium">{b}</span></p>)}
          </div>
        </div>
      </Section>

      <Section title="From papers to a market" lede="Our agents do the preparation. A person checks every step, and nothing opens without your signature.">
        <Steps items={[
          ['Tell us about it', 'The asset, its token if it has one, and where it trades today.'],
          ['Agents prepare the wrap', 'They read your papers, fill in the facts with the exact passage each came from, and list what they couldn’t answer.'],
          ['A person checks it', 'Every fact is approved, corrected or sent back. Each decision is kept on the record.'],
          ['It opens with a market', 'You sign, the token is wrapped, and it gets a market people can trade and help build.'],
        ]} />
        <p className="mt-4 text-[14px]" style={ink3}>Built and being prepared to open. Nothing has been wrapped on a network yet.</p>
      </Section>

      <Section>
        <Points items={[
          ['You stay in control', 'You keep the asset and the token. Mintware gives it somewhere to trade and can’t move what holders put in.'],
          ['Your rules travel with your token', 'Who may hold it and how it moves stay with the token, so only the right holders take part.'],
          ['Built where Stock Tokens trade', 'Robinhood Chain and Base, both on test networks today. Internal audit done; an outside audit comes before real money.'],
        ]} />
      </Section>

      <div id="talk" className="scroll-mt-20">
        <Band title="Launch with depth" lede="Tell us about your asset and we’ll be in touch. We work with a few owners at a time.">
          <div className="bg-white rounded-[20px] p-5 max-w-[520px]" style={{ color: 'var(--mw-ink)' }}><WaitlistForm source="issuer" button="Bring your asset" /></div>
        </Band>
      </div>
    </SitePage>
  )
}
