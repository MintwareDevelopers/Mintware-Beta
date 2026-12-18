import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    include: ['lib/**/*.test.ts', 'app/**/*.test.ts', 'tests/**/*.test.ts', 'scripts/**/*.test.mjs', 'components/**/*.test.ts'],
    // Self-audit proof-of-concept tests assert the pre-fix behaviour, so they fail once a finding is fixed.
    // They are evidence, not regressions: run them with `pnpm test:self-audit`.
    exclude: ['**/node_modules/**', ...(process.env.SELF_AUDIT === '1' ? [] : ['lib/__self_audit_*/**'])],
    coverage: {
      provider: 'v8',
      include: ['lib/rewards/**', 'lib/agentic/**', 'app/api/**'],
      exclude: ['**/*.test.ts'],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
})
