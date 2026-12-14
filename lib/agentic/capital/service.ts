import { loadCreditWatches } from '../credit/config'
import type { Address } from 'viem'
import { loadBundle, type Bundle } from '../mcp/bundle'
import { readCapital, type ReadOptions } from './read'
import { capitalView } from './facts'
export async function capitalBundle(): Promise<Bundle | undefined> {
  return process.env.AGENTIC_CAPITAL_BUNDLE
    ? loadBundle(process.env.AGENTIC_CAPITAL_BUNDLE)
    : undefined
}
/** Shared boundary for page and MCP. No auth secrets, sends, or model clients. */
export async function getCapitalView(wallet: Address, options: ReadOptions = {}) {
  return capitalView(await readCapital(wallet, options))
}
export async function localCapitalView(wallet: Address, chainId?: number) {
  const bundle = await capitalBundle()
  return getCapitalView(wallet, { credit: await loadCreditWatches(), chainId, assets: bundle?.assets.map((a) => a.asset) })
}
