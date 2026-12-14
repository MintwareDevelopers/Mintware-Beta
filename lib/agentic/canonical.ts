/** JSON fingerprints preserve array order and values, while ignoring object insertion order.
 * Match JSON persistence (toJSON/omitted undefined), with bigint encoded as an exact string.
 * This is deliberately separate from factKey's semantic text/array normalization.
 */
export function canonicalJson(value: unknown): string {
  const json = JSON.stringify(value, (_, item) =>
    typeof item === 'bigint' ? item.toString() : item,
  )
  if (json === undefined) throw Error('fingerprint_requires_json_value')
  function encode(item: unknown): string {
    if (Array.isArray(item)) return `[${item.map(encode).join(',')}]`
    if (item !== null && typeof item === 'object') {
      const object = item as Record<string, unknown>
      return `{${Object.keys(object)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${encode(object[key])}`)
        .join(',')}}`
    }
    return JSON.stringify(item)
  }
  return encode(JSON.parse(json))
}
