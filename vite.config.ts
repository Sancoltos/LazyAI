import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: { host: 'localhost', port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // Fonts and icons stay as files: the content security policy doesn't allow data: URLs.
  build: { target: 'es2022', assetsInlineLimit: 0 },
  test: { environment: 'jsdom', include: ['src/**/*.test.ts'] },
})
