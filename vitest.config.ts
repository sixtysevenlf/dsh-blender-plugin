import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const ROOT = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  resolve: {
    alias: { '#shared': path.join(ROOT, 'shared') },
  },
  test: {
    include: [
      'tests/unit/**/*.test.ts',
      'tests/integration/**/*.test.ts',
      'tests/contract/**/*.test.ts',
    ],
    exclude: ['tests/e2e/**', 'tests/**/*.selftest.mjs', 'tests/**/*_selftest.*'],
    environment: 'node',
    // Contract tests must never spawn a real backend on a random closed port;
    // this flag makes ensureBackend() take the deterministic unreachable path.
    env: { DSH_BLENDER_TEST_NO_SPAWN: '1' },
    testTimeout: 20_000,
    hookTimeout: 20_000,
    globalSetup: ['./tests/helpers/global-setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: ['src/**/*.ts', 'runtime/**/*.ts', 'shared/**/*.ts'],
      exclude: ['lib/**', 'tests/**', 'runtime/**/*.py', 'runtime/**/*.d.ts'],
    },
  },
})
