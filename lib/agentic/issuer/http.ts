/** Enforce limits while streaming, including chunked requests without Content-Length. */
export async function boundedJson(request: Request, maximum: number): Promise<unknown> {
  const reader = request.body?.getReader()
  if (!reader) throw Error('body_required')
  const chunks: Uint8Array[] = []; let size = 0
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > maximum) throw Error('body_too_large')
      chunks.push(part.value)
    }
  } finally { await reader.cancel() }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
