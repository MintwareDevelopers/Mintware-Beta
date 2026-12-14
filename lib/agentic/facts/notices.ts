import type { Fact } from './schema'
import { factDisclosures, labels, renderFact } from './render'

/** Validate code-owned notice grammar against the actual displayed facts, after composition. */
export function checkNotices(shown: Fact[], lines: string[]): string[] {
  const supplied = new Set<string>()
  for (const fact of shown.filter(f => f.status !== 'unknown')) {
    supplied.add(labels[fact.field])
    // Use the unknown template's topic label, without asserting that it is absent.
    supplied.add(renderFact({ ...fact, status: 'unknown', value: null, citations: [] } as Fact).text.replace(/^Not stated in the documents: |\.$/g, ''))
    for (const { value } of fact.status === 'conflicting' ? fact.sides : [fact]) {
      if (fact.type === 'price_source') {
        if ('publisher' in value && value.publisher) supplied.add('the price publisher')
        if ('frequency' in value && value.frequency || 'kind' in value && value.kind === 'fixed_offering') supplied.add('the price frequency')
        if ('markup' in value && value.markup || 'kind' in value && value.kind === 'fixed_offering') supplied.add('the purchase markup')
      }
      if (fact.type === 'redemption_route') {
        if ('payoutAsset' in value && value.payoutAsset || 'payout' in value && value.payout) supplied.add('the redemption payout asset')
        if ('deliveryLocation' in value && value.deliveryLocation) supplied.add('the delivery location')
      }
    }
  }
  const scoped = new Set(shown.flatMap(factDisclosures))
  return lines.filter(line => {
    const global = /^Not stated in the documents: (.+)\.$/i.exec(line)
    if (global) return supplied.has(global[1])
    if (/^For .*the documents do not state /i.test(line)) {
      // These strings are generated per displayed fact, preserving scope without exposing internal IDs.
      return !scoped.has(line)
    }
    const review = /^A fact about (.+) needs review and is not shown\.$/i.exec(line)
    if (review) return supplied.has(review[1])
    const unknown = /^(.+): unknown\. See the reviewed dossier\.$/i.exec(line)
    return !!unknown && [...supplied].some(topic => topic.toLowerCase() === unknown[1].toLowerCase())
  })
}
