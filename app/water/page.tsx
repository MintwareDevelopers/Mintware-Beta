import type { Metadata } from 'next'
import { SitePage, wrap, ink2 } from '@/components/site/Kit'
import { WaterScale } from './WaterScale'
import { WATER_CSS, WATER_PAGES, WATER_PAGE_COUNT } from './waterMarkup'

// The Mintware Water Bible (Version 2, December 2026), prepared with LiquidAcre for discussion. Public but
// unlisted: nothing links here and search engines are asked not to index it. The pages are generated from
// output/water-bible-2026-12/src (build.py --web); the PDF in /public/water is the same document.
export const metadata: Metadata = {
  title: 'The Mintware Water Bible · Mintware',
  description: 'LiquidAcre and Mintware: turning verified Texas water into capital. The record, the price, the market and the path to a first Texas pilot.',
  robots: { index: false, follow: false },
}

const PDF = '/water/mintware-water-bible-v2.pdf'

export default function WaterPage() {
  return (
    <SitePage>
      <section className={`${wrap} pt-[clamp(28px,4vw,56px)] pb-[clamp(20px,3vw,32px)] flex flex-wrap items-end justify-between gap-5`}>
        <div>
          <span className="inline-block text-[13px] font-semibold rounded-[7px] px-2.5 py-1" style={{ background: 'var(--mw-pale)', color: '#1F3BE0' }}>
            Version 2 · December 2026
          </span>
          <h1 className="text-[clamp(32px,3.6vw,48px)] leading-[1.02] mt-4">The Mintware Water Bible</h1>
          <p className="mt-3 text-[17px] leading-[1.5] max-w-[46em]" style={ink2}>
            With LiquidAcre: the asset, the law, the price, the market and the path to a first Texas pilot. {WATER_PAGE_COUNT} pages.
            For discussion only, not an offer of securities. Everything shown runs on test networks or is still a design.
          </p>
        </div>
        <a href={PDF} download className="ew-btn !min-h-[50px] !px-6 !text-[16px]">Download the PDF</a>
      </section>
      <div className={wrap}>
        <style dangerouslySetInnerHTML={{ __html: WATER_CSS }} />
        <WaterScale>
          <div className="wb" dangerouslySetInnerHTML={{ __html: WATER_PAGES }} />
        </WaterScale>
      </div>
    </SitePage>
  )
}
