// Checks saved chats in the real window, with the system's real key storage (Windows only).
//   npm run build
//   node scripts/check-history.mjs path/to/model.gguf [folder-for-screenshots]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { check, connect, failures, IDLE, sleep, start } from './drive.mjs'

const PORT = 9339
const [model, shots = mkdtempSync(join(tmpdir(), 'lazyai-check-'))] = process.argv.slice(2)
if (!model) throw new Error('Usage: node scripts/check-history.mjs model.gguf [folder]')
mkdirSync(shots, { recursive: true })
const data = mkdtempSync(join(tmpdir(), 'lazyai-data-'))
const MARKER = 'Zanzibarquokka'
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()

let run
let ui
const launch = async (first) => {
  run = start({ port: PORT, data, model: first && resolve(model) })
  ui = await connect(run, PORT, shots)
  await ui.until(`!!document.querySelector('.dot.ready')`)
}
const exited = () => new Promise((r) => (run.app.exitCode !== null || run.app.signalCode ? r() : run.app.once('exit', r)))
const quit = async () => {
  ps(`(Get-Process -Id ${run.app.pid}).CloseMainWindow() | Out-Null`)
  await Promise.race([exited(), sleep(8000)])
}
/** Files the app wrote that contain the text, in either common encoding. */
const leaks = () => {
  const found = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else {
        let bytes
        try { bytes = readFileSync(path) } catch { continue }
        if (bytes.includes(MARKER) || bytes.includes(Buffer.from(MARKER, 'utf16le'))) found.push(relative(data, path))
      }
    }
  }
  walk(data)
  return found
}
const titles = () => ui.js(`[...document.querySelectorAll('nav .open .name')].map((e) => e.textContent)`)
const openChat = (text) => ui.js(`[...document.querySelectorAll('nav .open')].find((b) => b.textContent.includes(${JSON.stringify(text)})).click()`)
const inRow = (title, button) =>
  ui.js(`[...[...document.querySelectorAll('nav li')].find((li) => li.textContent.includes(${JSON.stringify(title)})).querySelectorAll('button')].find((b) => b.textContent.trim() === '${button}').click()`)

try {
  // Killed within seconds of the very first launch, before Windows' protection for the key is on disk.
  await launch(true)
  await ui.say('Hi')
  await ui.until(IDLE)
  const early = !existsSync(join(data, 'lazyai.key'))
  run.app.kill()
  await exited()
  await sleep(500)
  await launch(true)
  check('a crash in the first seconds means a clean start, not a locked one', early && !(await ui.js(`!!document.querySelector('.banner')`)), early ? '' : 'the kill came too late to test this')
  check('an empty list explains itself', await ui.js(`document.querySelector('nav .empty')?.textContent.includes('encrypted')`))
  await ui.say(`${MARKER} is my pet's name. Reply with one short sentence.`)
  await ui.until(IDLE)
  check('a new chat joins the list', (await titles())[0]?.startsWith(MARKER))
  await ui.click('New chat')
  await ui.say('Write a very long and detailed story about a river, with many chapters.')
  await ui.until(`document.querySelector('.reply')?.innerText.length > 100`)

  // Look at another chat while this one is being answered.
  await openChat(MARKER)
  check('another chat can be opened during a reply', await ui.until(`document.querySelector('.user')?.textContent.includes('${MARKER}')`, 3000))
  check('the list shows which chat is being answered', await ui.js(`document.querySelectorAll('nav .dot.loading').length === 1`))
  await sleep(400)
  await openChat('river')
  const length = await ui.until(`document.querySelector('.user')?.textContent.includes('river')`, 3000) && (await ui.js(`document.querySelector('.reply').innerText.length`))
  check('and the reply carried on meanwhile', await ui.until(`document.querySelector('.reply').innerText.length > ${length + 50}`, 5000))
  await ui.shot('9-chat-list')

  // End the app abruptly, half way through a reply. By now the key must be safe.
  for (let i = 0; i < 40 && !existsSync(join(data, 'lazyai.key')); i++) await sleep(500)
  check('the key is confirmed', existsSync(join(data, 'lazyai.key')))
  await ui.click('New chat')
  await ui.say('Write a very long and detailed story about a mountain, with many chapters.')
  await ui.until(`document.querySelector('.reply')?.innerText.length > 100`)
  await sleep(1500)
  check('nothing readable on disk while running', leaks().length === 0, leaks().join(', '))
  run.app.kill()
  await exited()
  await sleep(500)
  check('nothing readable on disk after a crash', leaks().length === 0, leaks().join(', '))

  await launch()
  check('chats are back after a crash', JSON.stringify((await titles()).map((t) => t.split(' ')[0]).sort()) === JSON.stringify(['Write', 'Write', MARKER]), (await titles()).join(' | '))
  check('the app opens on a new chat', await ui.js(`!document.querySelector('.reply')`))
  await openChat('mountain')
  check('the interrupted reply was kept', await ui.until(`document.querySelector('.reply')?.innerText.length > 100 && document.querySelector('.note')?.textContent === 'Stopped'`, 3000))
  await openChat(MARKER)
  await ui.until(`document.querySelector('.user')?.textContent.includes('${MARKER}')`)
  await ui.say('What is my pet called? Answer with the name only.')
  await ui.until(`document.querySelectorAll('.reply').length === 2 && ${IDLE}`)
  const recalled = await ui.js(`document.querySelectorAll('.reply')[1].innerText`)
  check('a reopened chat remembers what was said', /zanzibar/i.test(recalled), recalled.replace(/\s+/g, ' ').slice(0, 80))

  await inRow('river', 'Rename')
  await ui.until(`!!document.querySelector('nav input')`)
  await ui.cdp('Input.insertText', { text: 'Renamed chat' })
  await ui.key('Enter', 13)
  check('renaming works', await ui.until(`[...document.querySelectorAll('nav .open .name')].some((e) => e.textContent === 'Renamed chat')`, 3000))
  await inRow('Renamed chat', 'Delete')
  await sleep(100)
  check('deleting asks first', await ui.js(`document.querySelector('nav').innerText.includes('Delete this chat?')`) && (await ui.js(`document.querySelectorAll('nav li').length`)) === 3)
  await ui.js(`document.querySelector('nav button.danger').click()`)
  check('deleting removes only that chat', await ui.until(`document.querySelectorAll('nav li').length === 2`, 3000) && (await titles()).some((t) => t.startsWith(MARKER)))
  check('page raised no errors', ui.errors.length === 0, ui.errors.join(' | ').slice(0, 300))
  await quit()
  check('closing leaves only encrypted files', leaks().length === 0 && !readdirSync(data).includes('models.json'), readdirSync(data).filter((f) => f.startsWith('lazyai')).join(', '))
  check('the database has no readable header', readFileSync(join(data, 'lazyai.db')).subarray(0, 6).toString('latin1') !== 'SQLite')

  // Break the key.
  const key = readFileSync(join(data, 'lazyai.key'))
  key[key.length - 5] ^= 0xff
  writeFileSync(join(data, 'lazyai.key'), key)
  run = start({ port: PORT, data })
  ui = await connect(run, PORT, shots)
  check('locked chats are explained', await ui.until(`document.querySelector('.banner')?.innerText.includes('can’t be unlocked')`, 10_000))
  await ui.shot('10-locked')
  await ui.click('Start a new list')
  check('a new list can be started', await ui.until(`!document.querySelector('.banner')`, 5000))
  await quit()
  check('the locked chats were kept', readdirSync(data).some((f) => /^locked-\d+-lazyai\.db$/.test(f)))
} finally {
  if (run && run.app.exitCode === null) run.app.kill()
  await sleep(500)
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
}
console.log(`screenshots in ${shots}`)
process.exit(failures() ? 1 : 0)
