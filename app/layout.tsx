import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { Plus_Jakarta_Sans, Space_Grotesk, JetBrains_Mono, Geist, Geist_Mono, Funnel_Display } from 'next/font/google'
import { Analytics } from '@vercel/analytics/next'
import { Providers } from '@/components/web2/providers'
import { Toaster } from 'sonner'
import { CommandPalette } from '@/components/web2/CommandPalette'
import { MwFooter } from '@/components/web2/MwFooter'
import { ScrollProgress, RevealObserver } from '@/components/web2/motion'
import './globals.css'

const jakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-jakarta',
  weight: ['300', '400', '500', '600', '700'],
})

// ATX Settlemint (Phase-3 design language) — additive; existing pages keep Jakarta/DM Mono
const spaceGrotesk = Space_Grotesk({
  subsets: ['latin'],
  variable: '--font-space-grotesk',
  weight: ['400', '500', '600', '700'],
})

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains',
  weight: ['400', '500'],
})

// Mineral (2026-10 redesign): Geist for UI and display, Geist Mono for figures
const geist = Geist({ subsets: ['latin'], variable: '--font-geist', weight: ['400', '500', '600', '700'] })
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono', weight: ['400', '500', '600'] })

// Blue redesign (2026-12): Funnel Display for headings and large figures
const funnel = Funnel_Display({ subsets: ['latin'], variable: '--font-funnel', weight: ['400', '500', '600'] })

const BASE_URL = 'https://mintware.finance'

export const metadata: Metadata = {
  title:       'Mintware — Every token deserves a market',
  description: 'Tokenizing makes a token. Liquidity makes it a market. Mintware builds those markets, and anyone can help build them and earn from them.',
  metadataBase: new URL(BASE_URL),
  icons: {
    icon: [
      { url: '/icon.svg',         type: 'image/svg+xml'  },
      { url: '/icon-192.png',     sizes: '192x192'       },
      { url: '/icon-512.png',     sizes: '512x512'       },
      { url: '/icon-dark-32x32.png', sizes: '32x32'      },
    ],
    apple: [{ url: '/apple-icon.png', sizes: '180x180' }],
    shortcut: '/icon-dark-32x32.png',
  },
  openGraph: {
    type:        'website',
    url:         BASE_URL,
    siteName:    'Mintware',
    title:       'Mintware — Every token deserves a market',
    description: 'Tokenizing makes a token. Liquidity makes it a market. Mintware builds those markets, and anyone can help build them and earn from them.',
    images: [{ url: '/opengraph-image', width: 1200, height: 630 }],
  },
  twitter: {
    card:        'summary_large_image',
    site:        '@Mintware_Fi',
    creator:     '@Mintware_Fi',
    title:       'Mintware — Every token deserves a market',
    description: 'Tokenizing makes a token. Liquidity makes it a market. Mintware builds those markets, and anyone can help build them and earn from them.',
    images:      ['/opengraph-image'],
  },
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Per-request CSP nonce from proxy.ts. Reading request headers also renders every page on
  // demand, which nonce-based CSP requires (a prerendered page cannot carry a fresh nonce).
  const nonce = (await headers()).get('x-nonce') ?? undefined
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${jakarta.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable} ${geist.variable} ${geistMono.variable} ${funnel.variable} antialiased`}>
        {/* Enable motion before paint so scroll-reveal never flashes hidden and
            degrades to fully-visible content when JS is off. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: "document.documentElement.classList.add('js-motion')" }} />
        <ScrollProgress />
        <RevealObserver />
        <Providers>
          {children}
          <MwFooter />
          <CommandPalette />
          <Toaster
            position="bottom-right"
            toastOptions={{
              style: {
                fontFamily: 'var(--font-geist), Geist, sans-serif',
                fontSize: 13,
                borderRadius: 12,
              },
            }}
          />
        </Providers>
        <Analytics />
      </body>
    </html>
  )
}
