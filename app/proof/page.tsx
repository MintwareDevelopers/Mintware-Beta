import { ProofMarkets } from '@/components/site/ProofMarkets'
import { Band, Btn, Points, Section, SiteHero, SitePage } from '@/components/site/Kit'

export const metadata = { title: 'Proof on the network · Mintware', description: 'Every Mintware market is a public contract you can check yourself. Read live from the network.' }

// What can be checked today, read live. The old records of the retired testnet setup are no longer shown here.
export default function ProofPage() {
  return (
    <SitePage>
      <SiteHero
        tag="Proof on the network"
        title={<>Don’t take our word for it</>}
        lede="Every Mintware market is a public contract on its network. Here they are, read live, with a link to check each one yourself."
      />
      <Section title="Every market, read live" lede="What’s inside and how it earns come straight from the network, not from our database.">
        <ProofMarkets />
      </Section>
      <Section title="Where things stand">
        <Points items={[
          ['Test networks today', 'Earning runs on public test networks with free test money. Swapping on the swap page is real.', 'Now', true],
          ['Internal audit done', 'We have reviewed the contracts ourselves. No outside firm has audited them yet; that comes before real money.'],
          ['Every move recorded', 'Each step our agents prepare and a person approves is written to a record that can’t be changed.'],
        ]} />
      </Section>
      <Band title="Try a market yourself" lede="Use free test money and follow every step on the network." aside={<Btn href="/app/markets" light>See the markets</Btn>} />
    </SitePage>
  )
}
