// Keep the verifier's scope vocabulary shared with containment agreement.
export const scopeMarkers = ['only', 'solely', 'exclusively', 'except', 'unless', 'subject to', 'if', 'provided', 'per', 'for', 'when'] as const
export const priceMarkers = ['plus', 'less', 'net of', 'minus', 'including', 'excluding', 'fee', 'fees', 'spread', 'premium', 'discount'] as const
const containmentMarkers = [...scopeMarkers, 'not', 'no', 'non', 'never', 'neither', 'nor', 'without',
  'excluding', 'other than', 'before', 'after', 'until', 'within', 'up to', 'at least', 'minimum', 'maximum']

/** Inputs use the same normalization as literal agreement. Marker prefixes are conservative. */
export function safeContainment(longer: string, shorter: string): boolean {
  const start = longer.indexOf(shorter)
  if (start < 0 || !shorter) return false
  const end = start + shorter.length
  const pattern = [...containmentMarkers].sort((a, b) => b.length - a.length)
    .map(marker => marker.replaceAll(' ', '[^\\p{L}\\p{N}]+')).join('|')
  const markers = longer.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(?:${pattern})`, 'gu'))
  // Check both removed ends, including a marker cut by the retained substring.
  for (const match of markers) {
    if (match.index < start || match.index + match[0].length > end) return false
  }
  return true
}
