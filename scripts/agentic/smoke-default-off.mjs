#!/usr/bin/env node
// Run after pnpm build --webpack. Starts only a temporary loopback production server.
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { globSync } from 'node:fs'
import { once } from 'node:events'
const probe = createServer()
await new Promise((yes, no) => { probe.once('error', no); probe.listen(0, '127.0.0.1', yes) })
const port = probe.address().port
await new Promise(yes => probe.close(yes))
const env = { ...process.env, NODE_ENV: 'production' }
for (const name of Object.keys(env)) if (name.startsWith('AGENTIC_')) delete env[name]
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
let ready = false
server.stdout.on('data', chunk => { if (chunk.toString().includes('Ready')) ready = true })
server.stderr.on('data', () => {})
try {
  for (let i = 0; !ready && i < 100; i++) {
    if (server.exitCode !== null) throw Error('Production server exited before ready')
    await new Promise(yes => setTimeout(yes, 100))
  }
  if (!ready) throw Error('Production server readiness timeout')
  const pages = [...globSync('app/app/agentic/**/page.tsx')].map(file => '/' + file.replace(/^app\//, '').replace(/\/page\.tsx$/, '').replace(/\[[^/]+\]/g, 'default-off-probe'))
  pages.push('/app/rwas/wrap/base-test-rwa-wrapper')
  pages.push('/app/rwas/issue')
  const routes = [...globSync('app/api/agentic/**/route.ts')].map(file => '/' + file.replace(/^app\//, '').replace(/\/route\.ts$/, '').replace(/\[[^/]+\]/g, 'default-off-probe'))
  for (const [method, paths] of [['GET', pages], ['POST', routes]]) for (const path of paths) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, redirect: 'manual', signal: AbortSignal.timeout(20000) })
    await response.arrayBuffer()
    if (response.status !== 404) throw Error(`${method} ${path}: expected 404, got ${response.status}`)
    console.log(`404 ${method} ${path}`)
  }
  console.log(`PASS: ${pages.length} pages and ${routes.length} APIs default OFF on the built production server.`)
} finally {
  if (server.exitCode === null) {
    const stopped = once(server, 'exit'); server.kill('SIGTERM')
    const timer = setTimeout(() => server.kill('SIGKILL'), 3000)
    try { await stopped } finally { clearTimeout(timer) }
  }
}
