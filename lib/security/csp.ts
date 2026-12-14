// Content-Security-Policy builder — one home for the browser allowlists.
//
// Pages get a per-request nonce from proxy.ts: `script-src` allows only scripts carrying that
// nonce plus whatever those scripts load ('strict-dynamic'), so injected inline script no longer
// runs. Server-side hosts (li.quest, coingecko, zerion, nansen, pyth, easscan) are intentionally
// EXCLUDED — they're API-route calls, not browser calls. RPC hosts are pinned in lib/web3/wagmi.ts.
//
// 'unsafe-eval' is only added in development (React uses eval for dev error stacks; production
// does not). style-src keeps 'unsafe-inline': React `style` attributes and wallet/toast libraries
// set inline styles, and nonces cannot cover style attributes.

export const CONNECT_SRC = [
  "'self'", 'blob:', 'data:',
  'https://attribution-scorer.ceo-1f9.workers.dev',
  'https://mainnet.base.org', 'https://sepolia.base.org', 'https://base-sepolia-rpc.publicnode.com',
  'https://arb1.arbitrum.io', 'https://ethereum-rpc.publicnode.com',
  // LP Gateway (audit O-5 / HO-3): Robinhood Chain testnet (46630) + mainnet (4663) RPC origins only.
  'https://rpc.testnet.chain.robinhood.com', 'https://rpc.mainnet.chain.robinhood.com',
  // Round-3 audit: pin our Supabase project, never `*.supabase.co`.
  'https://bqwcwrnqpayfndgmceal.supabase.co', 'wss://bqwcwrnqpayfndgmceal.supabase.co',
  'https://*.privy.io', 'https://*.privy.systems',
  'wss://relay.walletconnect.org', 'wss://relay.walletconnect.com', 'https://relay.walletconnect.com',
  'https://explorer-api.walletconnect.com', 'https://api.web3modal.org', 'https://pulse.walletconnect.org',
  'https://verify.walletconnect.com', 'https://verify.walletconnect.org',
  'https://keys.coinbase.com', 'wss://www.walletlink.org', 'https://cca-lite.coinbase.com',
  'https://chain-proxy.wallet.coinbase.com',
  'https://metamask-sdk-socket.metafi.codefi.network', 'wss://metamask-sdk-socket.metafi.codefi.network',
  'https://va.vercel-scripts.com',
]

export const FRAME_SRC = [
  "'self'", 'https://auth.privy.io', 'https://*.privy.io',
  'https://verify.walletconnect.com', 'https://verify.walletconnect.org',
]

/** The embeddable treasury badge is read-only public data and may be framed anywhere. */
export function isFrameablePath(pathname: string): boolean {
  return /^\/org\/[^/]+\/badge\/?$/.test(pathname)
}

/** A fresh, unpredictable nonce for one response. */
export function createNonce(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

export function buildPageCsp(opts: { nonce: string; isDev: boolean; frameable?: boolean }): string {
  const { nonce, isDev, frameable = false } = opts
  if (!/^[A-Za-z0-9+/=]{16,}$/.test(nonce)) throw new Error('invalid CSP nonce')
  const script = ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", "'wasm-unsafe-eval'", 'https://va.vercel-scripts.com']
  if (isDev) script.push("'unsafe-eval'")
  return [
    "default-src 'self'",
    `connect-src ${CONNECT_SRC.join(' ')}`,
    "img-src 'self' data: https:", // token/avatar logos are unbounded hosts
    "font-src 'self' data:",       // next/font self-hosts
    "style-src 'self' 'unsafe-inline'",
    `script-src ${script.join(' ')}`,
    `frame-src ${FRAME_SRC.join(' ')}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    frameable ? 'frame-ancestors *' : "frame-ancestors 'none'",
  ].join('; ') + ';'
}

/** API and other non-HTML responses never need to run script or be framed. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none';"
