import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const root = fileURLToPath(new URL('.', import.meta.url))

export default defineConfig({
  root,
  server: { fs: { allow: [resolve(root, '..')] } },
  resolve: {
    dedupe: ['vitest'],
    alias: {
      '@core': resolve(root, 'src/core'),
      '@shared': resolve(root, 'src/shared'),
      '@renderer': resolve(root, 'src/renderer/src'),
      '@vendor': resolve(root, 'src/vendor')
    }
  },
  test: {
    environment: 'node',
    globals: false,
    projects: [
      { extends: true, test: { name: 'client', include: ['src/**/*.test.ts'] } },
      { extends: true, test: { name: 'governance', include: ['../ops/**/*.test.mjs', 'scripts/testing/**/*.test.mjs'] } }
    ]
  }
})
