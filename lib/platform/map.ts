// The platform map: every product instance the agents look after, by id, with its kind and plain name.
// Read from the reviewed agent configuration (the same files the agent registry validates), so pages, alerts and
// the OS never keep their own copy of what exists. Pure data: safe to import from server and client code.
import operations from '@/config/agentic/operations.json'
import wrapped from '@/config/agentic/wrapped-market.json'
import deployments from '@/config/deployments.json'
import { PRODUCT_KINDS, type KindId } from './kinds'

export type Instance = { id: string; kind: KindId; chainId: number; name: string; href?: string }

// The wrapped market joins only once its deployment is recorded, matching the agent registry.
const wrappedLive = (deployments.testnet['base-sepolia'].MintwareWrappedMarket as { status?: string }).status !== 'pending-broadcast'
const rows = [...operations, ...(wrappedLive ? [wrapped.operation] : [])] as { id: string; kind: string; chainId: number; name?: string; href?: string }[]

export const PLATFORM: Instance[] = rows
  .filter((r): r is typeof r & { kind: KindId } => r.kind in PRODUCT_KINDS)
  .map((r) => ({ id: r.id, kind: r.kind, chainId: r.chainId, name: r.name ?? PRODUCT_KINDS[r.kind].noun, href: r.href }))

const byId = new Map(PLATFORM.map((i) => [i.id, i]))
export const instance = (id: string) => byId.get(id)
/** A plain name for an instance id; unknown ids never echo raw. */
export const instanceName = (id: string) => byId.get(id)?.name ?? 'Agent market'
