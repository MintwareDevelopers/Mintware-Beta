import { defineConfig } from 'vitest/config'
import path from 'node:path'

// Offline audit: disable Vite env-file loading and keep generated cache in the audit directory.
export default defineConfig({
  envDir: false,
  cacheDir: path.resolve('docs/developers/audits/2026-12-self-audit/platform-vite-cache'),
  test: { environment: 'node', globals: true, include: ['lib/security/{csp,proxy}.test.ts'], cache: false },
  resolve: { alias: { '@': path.resolve('.') } },
})
