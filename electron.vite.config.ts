import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

const fromRoot = (path: string) => resolve(import.meta.dirname, path)

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: {
          index: fromRoot('src/main/index.ts'),
          metrics: fromRoot('src/main/metrics-worker.ts'),
          worker: fromRoot('src/main/sessions/worker.ts'),
          // Keep these importable without starting the app for the M0 checks.
          env: fromRoot('src/main/env.ts'),
          'fs-boundary': fromRoot('src/main/fs-boundary.ts'),
        },
        preserveEntrySignatures: 'strict',
        output: { entryFileNames: '[name].js' },
      },
    },
  },
  preload: {
    build: {
      lib: { entry: fromRoot('src/preload/index.ts'), formats: ['cjs'] },
      externalizeDeps: false,
      rolldownOptions: { output: { entryFileNames: 'index.cjs' } },
    },
  },
  renderer: {
    root: fromRoot('src/renderer'),
    // React Fast Refresh injects an inline script, which the renderer CSP disallows.
    server: { hmr: false, host: '127.0.0.1' },
    plugins: [react(), tailwindcss()],
  },
})
