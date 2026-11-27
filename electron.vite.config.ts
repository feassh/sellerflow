import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          main: resolve('apps/desktop/main.ts'),
          worker: resolve('apps/workflow-worker/worker.ts'),
        },
      },
    },
  },
  preload: { build: { rollupOptions: { input: { preload: resolve('apps/desktop/preload.ts') } } } },
  renderer: {
    root: 'apps/desktop/renderer',
    build: { rollupOptions: { input: resolve('apps/desktop/renderer/index.html') } },
  },
})
