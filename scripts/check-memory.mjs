// Checks memory across chats in the real window (Windows only).
//   npm run build
//   node scripts/check-memory.mjs path/to/model.gguf [folder-for-screenshots]
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { check, connect, failures, IDLE, sleep, start } from './drive.mjs'

const PORT = 9342
const [model, shots = mkdtempSync(join(tmpdir(), 'lazyai-check-'))] = process.argv.slice(2)
if (!model) throw new Error('Usage: node scripts/check-memory.mjs model.gguf [folder]')
mkdirSync(shots, { recursive: true })
const data = mkdtempSync(join(tmpdir(), 'lazyai-data-'))
const MARKER = 'Zanzibarquokka'

let run
let ui
const launch = async (first) => {
  run = start({ port: PORT, data, model: first && resolve(model) })
  ui = await connect(run, PORT, shots)
  await ui.until(`!!document.querySelector('.dot.ready')`)
}
const kill = async () => {
  if (run.app.exitCode === null && !run.app.signalCode) {
    const gone = new Promise((r) => run.app.once('exit', r))
    run.app.kill()
    await gone
  }
  await sleep(700)
}
const ask = async (text, fresh = true) => {
  if (fresh) await ui.click('New chat')
  const before = await ui.js(`document.querySelectorAll('.reply').length`)
  const started = performance.now()
  await ui.say(text)
  await ui.until(`document.querySelectorAll('.reply').length > ${fresh ? 0 : before} && !!document.querySelector('.reply:last-of-type .block')`)
  const first = performance.now() - started
  await ui.until(IDLE)
  return first
}
const used = () => ui.js(`document.querySelector('.used')?.textContent ?? ''`)
const facts = () => ui.js(`[...document.querySelectorAll('.memory .linked li')].map((li) => li.querySelector('div')?.textContent)`)
const readable = () => readdirSync(data).filter((f) => f.startsWith('lazyai') && readFileSync(join(data, f)).includes(MARKER))
const type = async (selector, text) => {
  await ui.js(`(() => { const i = document.querySelector('${selector}'); i.focus(); i.select() })()`)
  await ui.cdp('Input.insertText', { text })
  await ui.key('Enter', 13)
}

try {
  await launch(true)
  await ui.click('Memory')
  check('an empty memory explains itself', await ui.until(`document.querySelector('.memory')?.innerText.includes('Nothing remembered yet')`, 3000))
  await ui.click('Back to chat')

  await ask("I'm vegetarian. Suggest one dinner in one short sentence.", false)
  check('a fact is picked up and shown', await ui.until(`/vegetarian/i.test(document.querySelector('.learned')?.textContent)`, 20_000), await ui.js(`document.querySelector('.learned')?.textContent ?? ''`))
  await ui.shot('11-remembered')
  await ask('What should I cook tomorrow? Answer in one sentence.')
  check('another chat uses it', /vegetarian/i.test(await used()), await ui.js(`document.querySelector('.reply').innerText.slice(0, 160)`))
  await ui.js(`document.querySelector('.used').open = true`)
  await ui.shot('12-from-memory')
  await ask('What is 17 plus 5? Answer with the number only.')
  check('an unrelated question doesn’t', (await used()) === '')

  // Sent while the last message is being read for facts, which has to give way.
  const calm = await ask('What is 3 plus 4? Answer with the number only.', false)
  await sleep(1550)
  const busy = await ask('What is 6 plus 1? Answer with the number only.', false)
  check('learning doesn’t hold up the next message', busy < 1500, `first text after ${busy.toFixed(0)} ms, ${calm.toFixed(0)} ms when not learning`)

  await ui.click('Memory')
  await ui.until(`!!document.querySelector('.memory form input')`)
  await type('.memory form input', `My dog is called ${MARKER}`)
  check('a fact can be added', await ui.until(`document.querySelectorAll('.memory .linked li').length >= 2`, 3000), (await facts()).join(' | '))
  await ui.shot('13-memory')
  await ui.click('Edit')
  await ui.until(`!!document.querySelector('.memory .linked input')`)
  await type('.memory .linked input', `My parrot is called ${MARKER}`)
  check('and edited', await ui.until(`document.querySelector('.memory .linked li div')?.textContent === 'My parrot is called ${MARKER}'`, 3000))
  for (let i = 0; i < 40 && !existsSync(join(data, 'lazyai.key')); i++) await sleep(500)
  await kill()
  check('facts are encrypted on disk', readable().length === 0, readable().join(', '))
} catch (e) {
  check('ran to the end of the first part', false, e.message)
  if (run) await kill()
}

try {
  await launch()
  await ui.click('Memory')
  await ui.until(`!!document.querySelector('.memory form input')`)
  await ui.until(`!!document.querySelector('.memory .linked')`, 3000)
  check('facts survive a restart', (await facts()).some((f) => f.includes(MARKER)), (await facts()).join(' | '))
  await ui.js(`document.querySelector('.switch').click()`)
  check('memory can be turned off', await ui.until(`document.querySelector('.switch').getAttribute('aria-checked') === 'false'`, 3000))
  await ask('What should I cook for my parrot? Answer in one sentence.')
  check('and then isn’t used', (await used()) === '')
  await ui.click('Memory')
  await ui.until(`!!document.querySelector('.switch')`)
  await ui.js(`document.querySelector('.switch').click()`)
  await ui.until(`document.querySelector('.switch').getAttribute('aria-checked') === 'true'`, 3000)
  const before = (await facts()).length
  await ui.js(`[...document.querySelectorAll('.memory .linked button')].find((b) => b.textContent.trim() === 'Delete').click()`)
  check('one fact can be deleted', await ui.until(`document.querySelectorAll('.memory .linked li').length === ${before - 1}`, 3000))
  await ui.click('Forget everything')
  await sleep(100)
  check('forgetting everything asks first', await ui.js(`document.querySelector('.memory').innerText.includes('Forget everything?')`))
  await ui.click('Forget')
  check('and then does it', await ui.until(`document.querySelector('.memory').innerText.includes('Nothing remembered yet')`, 3000))
  check('page raised no errors', ui.errors.length === 0, ui.errors.join(' | ').slice(0, 300))
} finally {
  if (run) await kill()
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(`screenshots in ${shots}`)
process.exit(failures() ? 1 : 0)
