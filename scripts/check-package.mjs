// Checks the packaged app in release/ with a throwaway settings folder (Windows only).
//   npm run installer
//   node scripts/check-package.mjs path/to/model.gguf
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { check, connect, failures, IDLE, sleep } from './drive.mjs'

if (!process.argv[2]) throw new Error('Usage: node scripts/check-package.mjs model.gguf')
const model = resolve(process.argv[2])
const exe = resolve('release/win-unpacked/LazyAI.exe')
const data = mkdtempSync(join(tmpdir(), 'lazyai-data-'))
writeFileSync(join(data, 'models.json'), JSON.stringify({ models: [model], current: model }))
const fuses = execFileSync(process.execPath, ['node_modules/@electron/fuses/dist/bin.js', 'read', '--app', exe], { encoding: 'utf8' })
for (const [name, state] of [['RunAsNode', 'Disabled'], ['EnableNodeOptionsEnvironmentVariable', 'Disabled'], ['EnableNodeCliInspectArguments', 'Disabled'], ['EnableEmbeddedAsarIntegrityValidation', 'Enabled'], ['OnlyLoadAppFromAsar', 'Enabled']])
  check(`${name} is ${state.toLowerCase()}`, new RegExp(`\\b${name} is ${state}`).test(fuses))
const app = spawn(exe, ['--remote-debugging-port=9345', `--user-data-dir=${data}`], { stdio: 'ignore' })
try {
  const ui = await connect({ app, started: Date.now() }, 9345, data)
  check('the model loads', await ui.until(`!!document.querySelector('.dot.ready')`))
  check('it used the throwaway folder', existsSync(join(data, 'lazyai.db')))
  check('chats can be saved', await ui.js(`window.lazyai.storageStatus().then((s) => s.problem === null)`))
  await ui.say('Say hello.')
  await ui.until(IDLE)
  check('it replies', await ui.js(`document.querySelector('.reply .block')?.innerText.length > 0`))
  check('page raised no errors', ui.errors.length === 0, ui.errors.join(' | ').slice(0, 300))
} catch (e) {
  check('ran to the end', false, e.message)
} finally {
  spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'])
  await sleep(1000)
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
process.exit(failures() ? 1 : 0)
