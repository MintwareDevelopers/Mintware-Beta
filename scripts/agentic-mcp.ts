#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { loadBundle } from '../lib/agentic/mcp/bundle'
import { createAgenticServer } from '../lib/agentic/mcp/server'

async function main() {
  const { values } = parseArgs({ options: { data: { type: 'string' } } })
  if (!values.data) throw Error('data_required')
  const server = createAgenticServer(await loadBundle(values.data))
  const transport = new StdioServerTransport()
  await server.connect(transport)
  process.stdin.once('end', () => { void server.close() })
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close().finally(() => process.exit(0)) })
}
main().catch(() => { console.error('Agentic MCP startup failed: check --data and the local bundle.'); process.exit(1) })
