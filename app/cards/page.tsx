import { WaitlistForm } from '@/components/marketing/WaitlistForm'
import { CardVisual } from '@/components/marketing/CardVisual'
import { ink3, Points, Section, SiteHero, SitePage } from '@/components/site/Kit'

export const metadata = { title: 'Card, coming later · Mintware', description: 'A card that spends from a small balance and refills it from what you’ve earned. Not live yet.' }

// Cards stay off the menus until they're real (build plan). This page keeps the waitlist and says plainly what's coming.
export default function CardsPage() {
  return (
    <SitePage>
      <SiteHero
        tag="Coming later"
        title={<>Spend what you’ve earned</>}
        lede="A card that spends from a small card balance and tops it up from your earnings, only by what you spend. It isn’t live yet. Join the list and we’ll tell you when it is."
        actions={<div className="w-full max-w-[480px]"><WaitlistForm source="card" /></div>}
        aside={<div className="grid place-items-center"><CardVisual /></div>}
      />
      <Section title="What we’re building">
        <Points items={[
          ['It refills by what you spend', 'The card balance stays small. Each purchase is topped up from your earnings, and the rest keeps working.'],
          ['You set the limits', 'A daily refill limit you choose, and a freeze you can switch on in one tap.'],
          ['Your money stays yours', 'Your earnings sit in your own wallet. The card can only draw on them under the rules you set.'],
        ]} />
        <p className="mt-4 text-[14px]" style={ink3}>Cards will be issued through Bridge and Stripe. Details may change before launch.</p>
      </Section>
    </SitePage>
  )
}
