// Starts the built app with its own throwaway settings folder and drives its window.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// Chromium stops drawing a window that others cover completely. That's right for users, since it catches up
// when uncovered, but tests need it to keep drawing wherever it is.
const KEEP_DRAWING = '--disable-features=CalculateNativeWinOcclusion'

const electron = createRequire(import.meta.url)('electron')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const IDLE = `!!document.querySelector('.reply') && !document.querySelector('.reply[aria-busy=true]')`

let failed = 0
export const failures = () => failed
export function check(name, ok, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

export function start({ port, data, model, args = [] }) {
  const env = { ...process.env, LAZYAI_DATA: data }
  delete env.LAZYAI_MODEL
  if (model) env.LAZYAI_MODEL = model
  const app = spawn(electron, ['.', `--remote-debugging-port=${port}`, KEEP_DRAWING, ...args], { env, stdio: ['ignore', 'ignore', 'inherit'] })
  return { app, started: Date.now() }
}

export async function connect({ app, started }, port, shots) {
  let page
  while (!page && app.exitCode === null && Date.now() - started < 30_000) {
    page = await fetch(`http://127.0.0.1:${port}/json`)
      .then((r) => r.json())
      .then((l) => l.find((t) => t.type === 'page'))
      .catch(() => null)
    if (!page) await sleep(200)
  }
  if (!page) throw new Error('The app window never appeared')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, no) => ((ws.onopen = ok), (ws.onerror = no)))

  let nextId = 0
  const waiting = new Map()
  const errors = []
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.method === 'Log.entryAdded') errors.push(m.params.entry.text)
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? 'exception')
    const w = waiting.get(m.id)
    if (!w) return
    waiting.delete(m.id)
    m.error ? w.no(new Error(m.error.message)) : w.ok(m.result)
  }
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
  const key = async (name, code) => {
    for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: code, ...(name === 'Enter' && { text: '\r' }) })
  }
  const say = async (text) => {
    await js(`document.querySelector('textarea').focus()`)
    await cdp('Input.insertText', { text })
    await key('Enter', 13)
  }
  const click = (text) =>
    js(`(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === ${JSON.stringify(text)}); b?.click(); return !!b })()`)
  await cdp('Log.enable')
  await cdp('Runtime.enable')
  return { cdp, js, until, shot, key, say, click, errors }
}
