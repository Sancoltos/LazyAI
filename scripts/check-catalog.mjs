// Checks every model in electron/catalog.ts against Hugging Face. Developer-only: the app never does this.
import { build } from 'vite'

const { output } = await build({
  configFile: false,
  logLevel: 'error',
  build: { write: false, ssr: 'electron/catalog.ts', target: 'node22' },
})
const { CATALOG, pageFor } = await import(`data:text/javascript;base64,${Buffer.from(output[0].code).toString('base64')}`)
const licences = { 'Apache 2.0': 'license:apache-2.0', MIT: 'license:mit' }

const results = await Promise.all(
  CATALOG.map(async (m) => {
    const api = `https://huggingface.co/api/models/${m.repo}`
    const [info, files, page] = await Promise.all([
      fetch(api).then((r) => r.json()),
      fetch(`${api}/tree/main`).then((r) => r.json()),
      fetch(pageFor(m), { method: 'HEAD' }).then((r) => r.status),
    ])
    const size = Array.isArray(files) ? files.find((f) => f.path === m.file)?.size : undefined
    const problems = []
    if (size !== m.downloadBytes) problems.push(`size is ${size}, list says ${m.downloadBytes}`)
    if (!info.tags?.includes(licences[m.licence])) problems.push(`licence is ${info.tags?.find((t) => t.startsWith('license:'))}`)
    if (info.gated !== false) problems.push('needs an account')
    if (page !== 200) problems.push(`page gives HTTP ${page}`)
    console.log(`${problems.length ? 'FAIL' : 'ok  '}  ${m.name.padEnd(14)} ${m.repo}/${m.file}  ${problems.join('; ')}`)
    return problems.length
  }),
)
process.exit(results.some(Boolean) ? 1 : 0)
