import { DepthSlider } from '@/components/site/Story'
import { FeeMaths, LiveLending } from '@/components/site/MarketMaths'
import { Band, Btn, Section, SiteHero, SitePage } from '@/components/site/Kit'

export const metadata = { title: 'The maths of a market · Mintware', description: 'Why depth matters, how trading fees add up for a share of a market, and what lending pays right now.' }

// Only maths and our own live numbers: no projections from other platforms' rates.
export default function TheMath() {
  return (
    <SitePage>
      <SiteHero
        tag="The maths"
        title={<>The maths of a market</>}
        lede="Why depth matters, how fees add up for a share of a market, and what lending pays right now. No promises, just the arithmetic and our own live numbers."
      />
      <Section><DepthSlider /></Section>
      <Section title="How fees add up" lede="Every trade pays a fee into the market, and each person in it gets their share. Pick how busy the market is and how much of it is yours.">
        <FeeMaths />
      </Section>
      <Section title="What lending pays right now" lede="In markets that lend, dollars that aren’t needed for trading are lent out and borrowers pay interest on them. These are the live numbers.">
        <LiveLending />
      </Section>
      <Band title="See it in a real market" lede="Our markets run on test networks, so you can try every step with free test money." aside={<Btn href="/app/markets" light>See the markets</Btn>} />
    </SitePage>
  )
}
