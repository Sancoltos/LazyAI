// Drives the real app window and records its network activity (Windows only, about a minute).
//   npm run build
//   node scripts/check-app.mjs path/to/model.gguf [folder-for-screenshots]
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const [model, shots = mkdtempSync(join(tmpdir(), 'lazyai-check-'))] = process.argv.slice(2)
if (!model || !existsSync(model)) throw new Error('Usage: node scripts/check-app.mjs model.gguf [folder]')
mkdirSync(shots, { recursive: true })
const PORT = 9333
const SOAK = 25_000
const netlog = join(shots, 'netlog.json')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const ps = (script) => execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()
let failed = 0
const check = (name, ok, detail = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

const electron = createRequire(import.meta.url)('electron')
const app = spawn(electron, ['.', `--remote-debugging-port=${PORT}`, `--log-net-log=${netlog}`], {
  env: { ...process.env, LAZYAI_MODEL: resolve(model) },
  stdio: ['ignore', 'ignore', 'inherit'],
})
const started = Date.now()

// Every process descended from the app, and every TCP connection any of them opens.
// Windows reuses process numbers, so a child only counts if it started after its parent.
const watcher = spawn('powershell', ['-NoProfile', '-Command', `
  $names = @{}
  while ($true) {
    $all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,CommandLine)
    $ids = @{}
    foreach ($p in $all) { if ($p.ProcessId -eq ${app.pid}) { $ids[[int]$p.ProcessId] = $p } }
    do {
      $n = $ids.Count
      foreach ($p in $all) {
        $parent = $ids[[int]$p.ParentProcessId]
        if ($parent -and -not $ids.ContainsKey([int]$p.ProcessId) -and $p.CreationDate -ge $parent.CreationDate) { $ids[[int]$p.ProcessId] = $p }
      }
    } while ($ids.Count -gt $n)
    foreach ($p in $ids.Values) {
      if (-not $names.ContainsKey([int]$p.ProcessId)) {
        $names[[int]$p.ProcessId] = 1
        "#process $($p.ProcessId) $($p.Name) $($p.CommandLine)"
      }
    }
    foreach ($c in Get-NetTCPConnection -ErrorAction SilentlyContinue) {
      $p = $ids[[int]$c.OwningProcess]
      if ($p) { "$($p.Name)|$($c.State)|$($c.LocalAddress)|$($c.LocalPort)|$($c.RemoteAddress)|$($c.RemotePort)|$($p.ProcessId)" }
    }
    foreach ($u in Get-NetUDPEndpoint -ErrorAction SilentlyContinue) {
      if ($ids[[int]$u.OwningProcess] -and $u.LocalAddress -notmatch '^(127\\.|::1$)') { "#udp $($ids[[int]$u.OwningProcess].Name) $($u.LocalAddress):$($u.LocalPort)" }
    }
    '#poll'
    Start-Sleep -Milliseconds 200
  }`])
const commands = new Map()
const udp = new Set()
const seen = new Set()
let polls = 0
let partial = ''
watcher.stdout.on('data', (d) => {
  const lines = (partial + d).split(/\r?\n/)
  partial = lines.pop()
  for (const l of lines) {
    if (l === '#poll') polls++
    else if (l.startsWith('#udp ')) udp.add(l.slice(5))
    else if (l.startsWith('#process ')) commands.set(l.split(' ')[1], l)
    else if (!seen.has(l)) {
      seen.add(l)
      const [name, state, , , to, port, pid] = l.split('|')
      if (state !== 'Listen' && !/^(127\.|::|0\.0\.0\.0)/.test(to)) {
        console.log(`!! ${((Date.now() - started) / 1000).toFixed(1)}s ${name} ${pid} -> ${to}:${port} ${state}`)
        console.log(`   ${commands.get(pid)?.slice(0, 900)}`)
      }
    }
  }
})

let ws
let nextId = 0
const waiting = new Map()
const cdp = (method, params = {}) =>
  new Promise((ok, no) => {
    const id = ++nextId
    waiting.set(id, { ok, no })
    ws.send(JSON.stringify({ id, method, params }))
  })
const js = async (expression) => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true })
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
  return r.result.value
}
const until = async (expression, ms = 60_000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await js(expression)) return true
    await sleep(50)
  }
  return false
}
const shot = async (name) => {
  const { data } = await cdp('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(shots, `${name}.png`), Buffer.from(data, 'base64'))
}
const say = async (text) => {
  await js(`document.querySelector('textarea').focus()`)
  await cdp('Input.insertText', { text })
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
}
const IDLE = `!!document.querySelector('.reply') && !document.querySelector('.reply[aria-busy=true]')`

try {
  let page
  while (!page && app.exitCode === null && Date.now() - started < 30_000) {
    page = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null)
    if (!page) await sleep(200)
  }
  if (!page) throw new Error('The app window never appeared')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)))
  const violations = []
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.method === 'Log.entryAdded') violations.push(m.params.entry.text)
    const w = waiting.get(m.id)
    if (!w) return
    waiting.delete(m.id)
    m.error ? w.no(new Error(m.error.message)) : w.ok(m.result)
  }
  await cdp('Log.enable')
  console.log(`window open after ${Date.now() - started} ms`)
  const ready = await until(`!!document.querySelector('.dot.ready')`)
  check('model loads', ready, `${Date.now() - started} ms after launch`)
  await shot('1-ready')

  await say('Write a short intro sentence, then a JavaScript function that adds two numbers in a code block, then a three-item list.')
  const t = Date.now()
  await until(`!!document.querySelector('.block')`)
  const first = Date.now() - t
  await until(IDLE)
  check('reply streams and finishes', !(await js(`!!document.querySelector('.error')`)), `first text ${first} ms, ${await js(`document.querySelector('.note')?.textContent`)}`)
  check('styles and font load under the security policy', await js(`[...document.fonts].some((f) => f.status === 'loaded') && getComputedStyle(document.querySelector('.user')).borderTopLeftRadius === '12px'`))
  await shot('2-reply')

  await say('Write a very long and detailed story about a lighthouse keeper, with many chapters.')
  await until(`document.querySelectorAll('.reply').length === 2 && document.querySelectorAll('.reply')[1].innerText.length > 40`)
  // Finished messages must not be touched while a new one streams.
  await js(`window.__n = 0; new MutationObserver((m) => (window.__n += m.length)).observe(document.querySelector('.reply'), { subtree: true, childList: true, characterData: true, attributes: true }); 0`)
  await sleep(500)
  check('older messages are not redrawn while streaming', (await js('window.__n')) === 0)
  const stopAt = Date.now()
  await js(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Stop').click()`)
  await until(IDLE, 5000)
  check('stop button works', (await js(`[...document.querySelectorAll('.note')].at(-1).textContent`)) === 'Stopped', `${Date.now() - stopAt} ms`)

  check('no security policy errors in normal use', violations.length === 0, violations.join(' | ').slice(0, 300))

  // Try to break out from inside the page, as if the sanitiser had failed completely.
  const escapes = await js(`(async () => {
    const out = {}
    out.fetch = await fetch('https://example.com/').then(() => 'reached', () => 'blocked')
    out.engine = await fetch('http://127.0.0.1:${PORT}/json').then(() => 'reached', () => 'blocked')
    out.image = await new Promise((r) => { const i = new Image(); i.onload = () => r('reached'); i.onerror = () => r('blocked'); i.src = 'https://example.com/a.png' })
    const s = document.createElement('div'); s.innerHTML = '<img src=x onerror="window.__xss=1">'; document.body.append(s)
    await new Promise((r) => setTimeout(r, 300)); s.remove()
    out.script = window.__xss ? 'reached' : 'blocked'
    out.popup = window.open('https://example.com/') ? 'reached' : 'blocked'
    const a = document.createElement('a'); a.href = 'https://example.com/'; document.body.append(a); a.click()
    await new Promise((r) => setTimeout(r, 700)); a.remove()
    out.navigate = location.href === 'app://lazyai/' ? 'blocked' : 'reached'
    return out
  })()`)
  for (const [k, v] of Object.entries(escapes)) check(`page cannot use ${k}`, v === 'blocked')

  // The clipboard belongs to whoever is using this computer, so catch the text instead of copying it.
  const copied = await js(`(async () => {
    let text; navigator.clipboard.writeText = async (t) => { text = t }
    const b = document.querySelector('button.copy'); if (!b) return 'no code block'
    b.click(); await new Promise((r) => setTimeout(r, 100))
    const allowed = (await navigator.permissions.query({ name: 'clipboard-write' })).state
    return text === b.closest('.code').querySelector('code').textContent && b.textContent === 'Copied' && allowed === 'granted' ? 'ok' : JSON.stringify([text, b.textContent, allowed])
  })()`)
  check('copy button', copied === 'ok', copied)

  await js(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'New chat').click()`)
  check('new chat clears the conversation', await until(`!document.querySelector('.reply') && !!document.querySelector('.welcome')`, 2000))
  await js(`document.querySelector('.toggle').click()`)
  await say('Is 17 a prime number?')
  check('Think shows the reasoning', await until(`!!document.querySelector('.thoughts')?.textContent.length`, 15_000))
  await js(`document.querySelector('details').open = true`)
  await sleep(400)
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  check('Escape also stops', await until(IDLE, 3000))
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await shot('3-light')

  console.log(`idling ${SOAK / 1000}s to catch background traffic ...`)
  await sleep(SOAK)
} finally {
  // End the app abruptly, as a crash would, and see whether anything is left behind.
  const engines = seen.size ? [...seen].filter((l) => l.startsWith('llama-server')) : []
  ps(`Stop-Process -Id ${app.pid} -Force -ErrorAction SilentlyContinue; exit 0`)
  await sleep(1500)
  watcher.kill()
  const dir = resolve('engine').replaceAll("'", "''")
  const left = ps(`@(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" | Where-Object { $_.ExecutablePath -like '${dir}*' }).Count`)
  check('engine dies with the app', left === '0', `${left} left`)

  const rows = [...seen].map((l) => l.split('|'))
  const local = (a) => a === '127.0.0.1' || a === '::1'
  const listening = rows.filter((r) => r[1] === 'Listen')
  check('engine was observed', engines.length > 0, `${polls} polls`)
  check('nothing listens beyond this computer', listening.every((r) => local(r[2])), listening.map((r) => `${r[0]} ${r[2]}:${r[3]}`).join(', '))
  const outside = rows.filter((r) => r[1] !== 'Listen' && r[1] !== 'Bound' && !local(r[4]) && r[4] !== '0.0.0.0' && r[4] !== '::')
  check('no UDP sockets open to the network', udp.size === 0, [...udp].join(', '))
  check('no connection left this computer', outside.length === 0, outside.map((r) => `${r[0]} -> ${r[4]}:${r[5]} ${r[1]}`).join(', '))

  // The browser engine's own log shows what it wanted to send, even where the dead proxy stopped it.
  const log = existsSync(netlog) ? readFileSync(netlog, 'utf8') : ''
  const urls = new Set([...log.matchAll(/"url":"((?:https?|wss?):\/\/[^"]+)"/g)].map((m) => m[1].split('?')[0]))
  const wanted = [...urls].filter((u) => !/^https?:\/\/127\.0\.0\.1/.test(u))
  console.log(`browser log: ${log.length} bytes; outside addresses attempted: ${wanted.length ? '' : 'none'}`)
  for (const u of wanted) console.log(`   ${u}`)
  console.log(`screenshots in ${shots}`)
}
process.exit(failed ? 1 : 0)
