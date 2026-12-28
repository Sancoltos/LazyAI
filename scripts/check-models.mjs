// Checks the model screen, remembering a model, bad files and crash recovery in the real window (Windows only).
//   npm run build
//   node scripts/check-models.mjs path/to/model.gguf [folder-for-screenshots]
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { check, connect, failures, IDLE, sleep, start } from './drive.mjs'

const PORT = 9336
const [model, shots = mkdtempSync(join(tmpdir(), 'lazyai-check-'))] = process.argv.slice(2)
if (!model) throw new Error('Usage: node scripts/check-models.mjs model.gguf [folder]')
mkdirSync(shots, { recursive: true })
const data = mkdtempSync(join(tmpdir(), 'lazyai-data-'))
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
const quit = async (run) => {
  const gone = new Promise((r) => run.app.once('exit', r))
  ps(`(Get-Process -Id ${run.app.pid}).CloseMainWindow() | Out-Null`)
  await Promise.race([gone, sleep(8000)])
  if (run.app.exitCode === null) run.app.kill()
  return run.app.exitCode
}
const engineOf = (run) =>
  ps(`@(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe' AND ParentProcessId=${run.app.pid}").ProcessId -join ' '`)

let run
try {
  // First launch, with nothing set up.
  run = start({ port: PORT, data })
  let ui = await connect(run, PORT, shots)
  check('first launch offers suggestions', await ui.until(`document.querySelectorAll('.cards li').length > 0`, 20_000),
    (await ui.js(`[...document.querySelectorAll('.cards strong')].map((e) => e.textContent).join(', ')`)) + ` after ${Date.now() - run.started} ms`)
  console.log(`      ${await ui.js(`document.querySelector('.models > .meta').innerText`)}`)
  check('each suggestion has a reason, size, memory and licence', await ui.js(
    `[...document.querySelectorAll('.cards li')].every((c) => c.querySelector('p').textContent.length > 20 && /GB download · about .* GB memory · \\S+ · Apache/.test(c.querySelector('.meta').textContent))`))
  check('the Hugging Face notice is shown', await ui.js(`document.body.innerText.includes('will see your IP')`))
  check('no engine runs without a model', engineOf(run) === '')
  await ui.shot('5-first-run')
  check('page raised no errors', ui.errors.length === 0, ui.errors.join(' | ').slice(0, 300))
  await quit(run)

  // Link a model, then launch again without naming it.
  run = start({ port: PORT, data, model: resolve(model) })
  ui = await connect(run, PORT, shots)
  await ui.until(`!!document.querySelector('.dot.ready')`)
  await quit(run)
  run = start({ port: PORT, data })
  ui = await connect(run, PORT, shots)
  check('the model is remembered and loads by itself', await ui.until(`!!document.querySelector('.dot.ready')`))

  // Crash the engine in the middle of a reply.
  await ui.say('Write a very long story about the sea.')
  await ui.until(`document.querySelector('.reply')?.innerText.length > 100`)
  const before = engineOf(run)
  ps(`Stop-Process -Id ${before} -Force`)
  check('a crash is explained and the partial reply is kept', await ui.until(`document.querySelector('.error')?.innerText.includes('stopped before') && document.querySelectorAll('.block').length > 0`, 5000))
  await ui.shot('6-crashed')
  check('the engine restarts by itself', await ui.until(`!!document.querySelector('.dot.ready')`, 30_000))
  check('it is a new engine', engineOf(run) !== before && engineOf(run) !== '')
  await ui.click('Try again')
  check('Try again answers the same question', await ui.until(`!document.querySelector('.error') && document.querySelector('.reply')?.innerText.length > 100`))
  check('the question appears once', (await ui.js(`document.querySelectorAll('.user').length`)) === 1)
  await ui.key('Escape', 27)
  await ui.until(IDLE)

  // The model screen while chatting.
  await ui.js(`document.querySelector('header [title=Models]').click()`)
  check('the model list shows the one in use', await ui.until(`document.querySelector('.linked')?.innerText.includes('In use') && document.querySelectorAll('.cards li').length > 0`, 20_000))
  await ui.shot('7-models')
  await ui.key('Escape', 27)
  check('going back keeps the conversation', await ui.until(`!!document.querySelector('.reply')`, 2000))
  await ui.js(`document.querySelector('header [title=Models]').click()`)
  await ui.until(`!!document.querySelector('.linked')`)
  await ui.click('Remove')
  check('removing the model in use unloads it', await ui.until(`!!document.querySelector('.dot.none') && !document.querySelector('.linked')`, 8000))
  check('its engine has stopped', engineOf(run) === '')
  check('page raised no errors', ui.errors.length === 0, ui.errors.join(' | ').slice(0, 300))
  await quit(run)

  // A file that was linked but has since gone bad.
  const bad = join(data, 'bad.gguf')
  writeFileSync(bad, '<!DOCTYPE html>')
  run = start({ port: PORT, data, model: bad })
  ui = await connect(run, PORT, shots)
  check('a bad file is explained at launch', await ui.until(`document.querySelector('.problem')?.innerText.includes('isn’t a GGUF')`, 15_000))
  await ui.shot('8-bad-file')
  check('the app closes cleanly', (await quit(run)) === 0)
} finally {
  if (run?.app.exitCode === null) run.app.kill()
  await sleep(500)
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(`screenshots in ${shots}`)
process.exit(failures() ? 1 : 0)
