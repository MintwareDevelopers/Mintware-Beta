import { Band, Btn, Btn2, ink2, ink3, PALE, Points, Section, SiteHero, SitePage } from '@/components/site/Kit'

export const metadata = { title: 'For agents · Mintware', description: 'Money agents can use: pay per request, get paid the same way, and carry an identity others can check.' }

const SIDES: [string, string, [string, string][]][] = [
  ['Your agent pays', 'Buying data, compute or an API', [
    ['It asks', 'A normal web request to any x402 endpoint.'],
    ['It sees the price', 'The API answers with an amount in USDC.'],
    ['It pays and retries', 'A signed USDC transfer from the agent’s own wallet rides along with the retry.'],
  ]],
  ['Your API gets paid', 'Selling an API, a model or data', [
    ['Name a price', 'Put a per-request price on an endpoint.'],
    ['Check the payment', 'Verify the signed transfer before doing the work.'],
    ['Settle in USDC', 'It lands in your wallet. No billing system, no invoices.'],
  ]],
]
const TOOLS: [string, string, string][] = [
  ['Claude and Cursor', 'Mintware tools over MCP, for your assistant.', '@mintwarehq/mcp-server'],
  ['Coinbase AgentKit', 'Drop-in actions for AgentKit agents.', '@mintwarehq/agentkit-actions'],
  ['ElizaOS', 'A plugin your Eliza agents can call from conversation.', '@mintwarehq/eliza-plugin'],
]

export default function AgentsPage() {
  return (
    <SitePage active="agents">
      <SiteHero
        tag="For AI agents"
        title={<>Money agents can use</>}
        lede="Your agent can pay for what it uses one request at a time, charge for what it sells the same way, and carry an identity others can check."
        actions={<><Btn href="/docs">Start building</Btn><Btn2 href="#how">How a paid call works</Btn2></>}
        aside={
          <div className="ew-card p-6">
            <div className="flex items-center justify-between"><span><b className="font-semibold text-[18px] block">Mintware</b><small className="text-[14px]" style={ink3}>Registered agent</small></span><span className="font-display text-[30px]">#37297</span></div>
            <div className="grid grid-cols-2 gap-3 mt-5">{[['Standard', 'ERC-8004'], ['Network', 'Base'], ['Paid with', 'x402, in USDC'], ['Registered', 'March 2026']].map(([k, v]) => <div key={k} className="rounded-[14px] p-4" style={{ background: '#F6F8FF' }}><small className="block text-[13px]" style={ink3}>{k}</small><b className="font-semibold text-[16px]">{v}</b></div>)}</div>
          </div>
        }
      />

      <Section id="how" title="Pay per request, get paid the same way" lede="x402 puts payment inside the web request itself. No accounts to open, no keys to share, no monthly invoice.">
        <div className="grid gap-4 mt-9 min-[900px]:grid-cols-2">
          {SIDES.map(([t, who, steps]) => (
            <div key={t} className="ew-card p-7">
              <h3 className="text-[24px] font-medium">{t}</h3><small className="text-[14.5px]" style={ink3}>{who}</small>
              <ol className="list-none p-0 m-0 mt-5 grid gap-2.5">{steps.map(([a, b], i) => <li key={a} className="flex gap-3.5 rounded-[14px] px-4 py-3.5" style={{ background: '#F6F8FF' }}><span className="w-7 h-7 rounded-full grid place-items-center shrink-0 text-[13px] font-semibold text-white" style={{ background: '#2746FF' }}>{i + 1}</span><span><b className="font-semibold text-[15.5px]">{a}</b><small className="block text-[14.5px] leading-[1.5]" style={ink2}>{b}</small></span></li>)}</ol>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Works where you build" lede="The same actions for the three most common agent tools.">
        <div className="grid gap-4 mt-9 min-[860px]:grid-cols-3">{TOOLS.map(([t, d, pkg]) => (
          <div key={t} className="rounded-[22px] p-7 flex flex-col" style={{ background: PALE }}><h3 className="text-[22px] font-medium">{t}</h3><p className="mt-1.5 text-[16px] leading-[1.55]" style={ink2}>{d}</p><code className="mt-auto pt-5 block font-mono text-[13px] truncate" style={{ color: '#1F3BE0' }}>{pkg}</code></div>))}</div>
      </Section>

      <Section title="Our agents look after the markets" lede="Mintware’s own agents check every market on a schedule and prepare the work. A person approves every move, and every move is kept on a permanent record.">
        <Points items={[
          ['They watch', 'Prices, pool depth and lending are checked again and again, and anything off is flagged.', 'Test networks', true],
          ['They prepare', 'When a market needs a step, an agent prepares it, checked against the market’s rules, ready for a person.'],
          ['People decide', 'Nothing moves until a person approves it, and every approval is written to a record that can’t be changed.'],
        ]} />
      </Section>

      <Section title="What’s live, and what’s next">
        <Points items={[
          ['Pay and get paid per request', 'x402 payments in USDC, straight to the seller. Mintware’s own score API is paid this way.', 'Live', true],
          ['On-chain agent identity', 'ERC-8004 registration on Base. Mintware is agent #37297.', 'Live', true],
          ['Agent reputation', 'A track record built from how an agent actually pays and behaves.', 'Being built'],
        ]} />
      </Section>

      <Band title="Give your agent a way to pay" lede="Everything you need is in the docs." aside={<><Btn href="/docs" light>Read the docs</Btn><a href="/agents/leaderboard" className="text-[15px] underline text-white">See the agent leaderboard</a></>} />
    </SitePage>
  )
}
