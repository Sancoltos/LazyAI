import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [svelte()],
  // Fonts and icons stay as files: the content security policy doesn't allow data: URLs.
  build: { outDir: 'dist/ui', target: 'chrome156', assetsInlineLimit: 0 },
  test: { environment: 'jsdom', include: ['{src,electron}/**/*.test.ts'] },
})
