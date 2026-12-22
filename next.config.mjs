import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Content-Security-Policy. App pages get a per-request NONCE policy from proxy.ts
// (lib/security/csp.ts) — no 'unsafe-inline' for scripts. This static policy applies ONLY to the
// legacy static `.html` files in /public, which cannot carry a nonce; it is unchanged from the
// previous site-wide policy so those pages keep working. API responses get API_CSP.
const CSP_STATIC_HTML = [
  "default-src 'self'",
  "connect-src 'self' blob: data: https://attribution-scorer.ceo-1f9.workers.dev " +
    'https://mainnet.base.org https://sepolia.base.org https://base-sepolia-rpc.publicnode.com https://arb1.arbitrum.io https://ethereum-rpc.publicnode.com ' +
    // LP Gateway (audit O-5 / HO-3): the /earn money UI reads receipts + position state straight from the
    // Robinhood Chain RPC (`meta.rpcUrl`). Testnet (46630) + mainnet (4663) origins only — nothing else loosened.
    'https://rpc.testnet.chain.robinhood.com https://rpc.mainnet.chain.robinhood.com ' +
    // Round-3 audit: `*.supabase.co` made ANY Supabase project a valid exfil sink from injected script — pin ours.
    'https://bqwcwrnqpayfndgmceal.supabase.co wss://bqwcwrnqpayfndgmceal.supabase.co https://*.privy.io https://*.privy.systems ' +
    'wss://relay.walletconnect.org wss://relay.walletconnect.com https://relay.walletconnect.com ' +
    'https://explorer-api.walletconnect.com https://api.web3modal.org https://pulse.walletconnect.org ' +
    'https://verify.walletconnect.com https://verify.walletconnect.org ' +
    'https://keys.coinbase.com wss://www.walletlink.org https://cca-lite.coinbase.com https://chain-proxy.wallet.coinbase.com ' +
    'https://metamask-sdk-socket.metafi.codefi.network wss://metamask-sdk-socket.metafi.codefi.network ' +
    'https://va.vercel-scripts.com',
  "img-src 'self' data: https:", // token/campaign/avatar logos are unbounded hosts
  "font-src 'self' data:",       // next/font self-hosts
  "style-src 'self' 'unsafe-inline'", // RainbowKit/Sonner/inline attrs — unavoidable
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://va.vercel-scripts.com",
  "frame-src 'self' https://auth.privy.io https://*.privy.io https://verify.walletconnect.com https://verify.walletconnect.org",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
].join('; ') + ';'

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Never expose source maps in production — prevents reverse-engineering
  productionBrowserSourceMaps: false,

  // Don't advertise the framework/version in an X-Powered-By header (internal audit T32-INFO-04).
  poweredByHeader: false,

  // Vercel's 2-core / 8 GB build container ran out of memory in Next's built-in type check
  // (SIGKILL during "Running TypeScript", 2026-12-14). On Vercel only, that step is skipped;
  // the full `tsc --noEmit` runs instead as the "Typecheck" job in .github/workflows/ci.yml,
  // which must stay green (make it a required check). Local and CI `next build` still type-check.
  typescript: { ignoreBuildErrors: process.env.VERCEL === '1' },

  // Vercel's 2-core / 8 GB build container also ran out of memory while generating static pages
  // (T50 PR). Next's webpack memory optimizations lower the build's peak memory.
  // A custom webpack() config turns Next's separate build worker off by default; turning it back on
  // lowered peak build memory ~8% (5.2 GB -> 4.8 GB system, 4.0 -> 3.8 GB RSS) under an 8 GB / 2-CPU
  // cgroup, 2026-12-15, after a borderline Vercel preview OOM.
  experimental: { webpackMemoryOptimizations: true, webpackBuildWorker: true },

  // Disable Turbopack for production builds (use webpack) — Turbopack panics on 16.1.6 prod build
  bundlePagesRouterDependencies: true,

  async redirects() {
    return [
      // Retired campaign/leaderboard addresses. Their old /app targets no longer exist, so send them somewhere real.
      { source: '/dashboard', destination: '/app/portfolio', permanent: false },
      // The RWA explainer was folded into the section's front page.
      { source: '/app/rwas/how', destination: '/app/rwas#wrapping', permanent: true },
      // Functional app pages moved into the /app tier (IA Phase 1). Query params
      // (e.g. /swap?cid=, ?ref=) are preserved through Next redirects.
      { source: '/swap', destination: '/app/swap', permanent: true },
      { source: '/leaderboard', destination: '/app/markets', permanent: false },
      { source: '/profile', destination: '/app/portfolio', permanent: true },
      { source: '/create-campaign', destination: '/issuers', permanent: false },
      { source: '/manage/:campaign_id', destination: '/issuers', permanent: false },
      { source: '/rewards', destination: '/app/portfolio', permanent: false },
      { source: '/v2', destination: '/', permanent: true },
      { source: '/vaults', destination: '/app/markets', permanent: false },
      { source: '/defi', destination: '/app/markets', permanent: false },
      { source: '/teams', destination: '/issuers', permanent: true },
      { source: '/solutions/:path*', destination: '/issuers', permanent: true },
      { source: '/yield-payment-network', destination: '/cards', permanent: true },
      { source: '/earn', destination: '/cards', permanent: true },
      { source: '/app/rwa', destination: '/app/rwas', permanent: false },
      { source: '/app/rwa/:path*', destination: '/app/rwas/:path*', permanent: false },
      // One app (2026-10-31): the old /v1 platform and the pool pages moved under /app. Kept temporary until the
      // new addresses settle.
      { source: '/v1', destination: '/app/markets', permanent: false },
      { source: '/v1/rwas', destination: '/app/rwas', permanent: false },
      { source: '/v1/rwas/:path*', destination: '/app/rwas/:path*', permanent: false },
      { source: '/v1/portfolio', destination: '/app/portfolio', permanent: false },
      { source: '/v1/referrals', destination: '/app/portfolio?tab=invite', permanent: false },
      // Team placeholders with no real page behind them were removed (2026-10-31).
      { source: '/app/team/swap', destination: '/app/swap', permanent: false },
      // The illustrative /app/team/* screens were removed (2026-12-17); the real team area is /app/org.
      { source: '/app/team', destination: '/app/org', permanent: false },
      { source: '/app/team/:path*', destination: '/app/org', permanent: false },
      // The agent leaderboard showed seeded example agents and /curate was an internal tool (both removed 2026-12-17).
      { source: '/agents/leaderboard', destination: '/agents', permanent: false },
      { source: '/agent/:address', destination: '/agents', permanent: false },
      { source: '/curate', destination: '/app/os', permanent: false },
      // The agent-account lookup was retired (its API always answered 410); agents live under Previews.
      { source: '/app/agents', destination: '/app/previews/agents', permanent: false },
      // Account, Profile and Referrals folded into Portfolio (2026-10-31).
      { source: '/app/account', destination: '/app/portfolio', permanent: false },
      { source: '/app/profile', destination: '/app/portfolio', permanent: false },
      { source: '/app/referrals', destination: '/app/portfolio?tab=invite', permanent: false },
      { source: '/v1/swap', destination: '/app/swap', permanent: false },
      { source: '/v1/card', destination: '/app/previews/card', permanent: false },
      { source: '/v1/agents', destination: '/app/previews/agents', permanent: false },
      { source: '/v1/issuers', destination: '/app/previews/issuers', permanent: false },
      // Blue redesign (2026-12): the marketing Markets page is gone; the app's own market list is the one page.
      { source: '/markets', destination: '/app/markets', permanent: false },
      { source: '/markets/:pool', destination: '/app/markets/:pool', permanent: false },
      { source: '/about', destination: '/', permanent: true },
      { source: '/explorer', destination: '/', permanent: true },
      { source: '/earn/:pool', destination: '/app/markets/:pool', permanent: true },
    ]
  },

  images: {
    unoptimized: true,
  },

  async headers() {
    return [
      {
        // Everything EXCEPT the read-only public treasury badge stays frame-blocked.
        source: '/((?!org/[^/]+/badge).*)',
        headers: [
          // Prevent clickjacking
          { key: 'X-Frame-Options',       value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy',        value: 'strict-origin-when-cross-origin' },
          // Force HTTPS for 2 years incl. subdomains (no `preload` yet — that's a separate,
          // hard-to-reverse submission). Safe: the app is already HTTPS-only on Vercel.
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          // Deny powerful features this DeFi app's own origin never uses (wallet QR scanning
          // happens in the wallet app, not our page) + opt out of Topics/FLoC. Deliberately does
          // NOT set Cross-Origin-Opener-Policy: that would break Privy's popup login flow.
          { key: 'Permissions-Policy', value: 'geolocation=(), microphone=(), camera=(), browsing-topics=()' },
          // Page CSP (with nonce) is set per request in proxy.ts, not here.
        ],
      },
      {
        // Legacy static HTML in /public cannot carry a nonce: keep the previous policy for it.
        source: '/:file(.*\\.html)',
        headers: [{ key: 'Content-Security-Policy', value: CSP_STATIC_HTML }],
      },
      {
        // JSON/API responses never run script or render in a frame.
        source: '/api/:path*',
        headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none';" }],
      },
      {
        // The embeddable treasury badge (#6): read-only public data, no auth, no actions → safe to frame
        // anywhere. Deliberately omits X-Frame-Options (which has no "allow-any") and opens frame-ancestors.
        source: '/org/:slug/badge',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy',        value: 'strict-origin-when-cross-origin' },
          { key: 'Content-Security-Policy', value: 'frame-ancestors *;' },
        ],
      },
    ]
  },

  webpack(config, { isServer }) {
    config.resolve ??= {}
    config.resolve.alias ??= {}

    // Privy treats this as optional, but webpack still warns when it is absent.
    config.resolve.alias['@farcaster/mini-app-solana'] = path.join(
      __dirname,
      'lib/shims/farcaster-mini-app-solana.ts',
    )

    if (isServer) {
      // Torus broadcast channels are browser-only and trigger indexedDB noise during static generation.
      config.resolve.alias['@toruslabs/broadcast-channel'] = path.join(
        __dirname,
        'lib/shims/torus-broadcast-channel.ts',
      )
    }

    return config
  },
}

export default nextConfig
