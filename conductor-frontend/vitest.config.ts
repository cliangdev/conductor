import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    // See src/test/setup.ts: the 5 s default fails correct tests under parallel load.
    testTimeout: 20000,
    setupFiles: ['./src/test/setup.ts'],
    // Playwright specs are *.spec.ts; the manifest completeness test (*.test.ts) is vitest's.
    exclude: ['tests/e2e/**/*.spec.ts', 'tests/e2e/.auth/**', 'node_modules/**'],
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
})
