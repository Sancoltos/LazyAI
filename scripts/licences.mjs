// Collects the licences of the libraries built into the app. Electron and the engine ship their own.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'

const LIBRARIES = ['svelte', 'marked', 'dompurify', 'highlight.js', '@fontsource-variable/inter', 'better-sqlite3-multiple-ciphers']
const texts = LIBRARIES.map((name) => {
  const dir = `node_modules/${name}`
  const file = readdirSync(dir).find((f) => /^licen[sc]e/i.test(f))
  if (!file) throw new Error(`No licence file for ${name}`)
  return `${name} ${JSON.parse(readFileSync(`${dir}/package.json`, 'utf8')).version}\n\n${readFileSync(`${dir}/${file}`, 'utf8').trim()}\n`
})
writeFileSync('dist/LICENCES.txt', texts.join(`\n${'-'.repeat(80)}\n\n`))
