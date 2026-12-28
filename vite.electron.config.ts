import { builtinModules } from 'node:module'
import { defineConfig } from 'vite'

// The main process and the preload bridge. Sandboxed preload scripts must be CommonJS.
export default defineConfig({
  // Copies the icons beside the main process, for the window and taskbar.
  publicDir: 'build',
  build: {
    outDir: 'dist/electron',
    target: 'node24',
    minify: false,
    lib: { entry: { main: 'electron/main.ts', preload: 'electron/preload.ts' }, formats: ['cjs'] },
    rollupOptions: {
      // The database library loads a compiled file from its own folder, so it can't be bundled.
      external: ['electron', 'better-sqlite3-multiple-ciphers', /^node:/, ...builtinModules],
      output: { entryFileNames: '[name].cjs' },
    },
  },
})
