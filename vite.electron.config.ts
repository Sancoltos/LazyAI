import { builtinModules } from 'node:module'
import { defineConfig } from 'vite'

// The main process and the preload bridge. Sandboxed preload scripts must be CommonJS.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist/electron',
    target: 'node24',
    minify: false,
    lib: { entry: { main: 'electron/main.ts', preload: 'electron/preload.ts' }, formats: ['cjs'] },
    rollupOptions: {
      external: ['electron', /^node:/, ...builtinModules],
      output: { entryFileNames: '[name].cjs' },
    },
  },
})
