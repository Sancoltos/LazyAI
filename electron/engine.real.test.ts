// @vitest-environment node
// Runs the bundled engine. The main test needs a small model: LAZYAI_TEST_MODEL=path/to/small.gguf
import { execFileSync } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { streamReply } from './chat'
import { Engine } from './engine'
import { detectHardware } from './hardware'
import { call } from './http'
import type { ChatEvent } from './types'

const model = process.env.LAZYAI_TEST_MODEL
const settled = (engine: Engine) =>
  vi.waitFor(() => expect(engine.status.state).toMatch(/ready|failed/), { timeout: 60_000, interval: 50 })

it.skipIf(!model)('chats, stops and shuts down', { timeout: 90_000 }, async () => {
  const engine = new Engine(resolve('engine'))
  await engine.load(model!)
  await settled(engine)
  expect(engine.status).toMatchObject({ state: 'ready' })
  const endpoint = engine.endpoint!
  const ask = async (content: string, think = false, signal = new AbortController().signal, on = (_: ChatEvent) => {}) => {
    const events: ChatEvent[] = []
    await streamReply(endpoint, [{ role: 'user', content }], think, signal, (e) => (events.push(e), on(e)))
    return events
  }

  // The API key is enforced.
  expect((await call({ ...endpoint, key: 'wrong' }, 'POST', '/v1/chat/completions', { body: {} })).statusCode).toBe(401)

  // Thinking only happens when asked for.
  const plain = await ask('Say hello.')
  expect(plain.at(-1)).toMatchObject({ type: 'done', reason: 'finished' })
  expect(plain.some((e) => e.type === 'thinking')).toBe(false)
  const cancelThinking = new AbortController()
  const thought = await ask('What is 2 + 2?', true, cancelThinking.signal, (e) => e.type === 'thinking' && cancelThinking.abort())
  expect(thought.some((e) => e.type === 'thinking')).toBe(true)

  // Stopping early frees the engine for the next message straight away.
  const cancel = new AbortController()
  let count = 0
  const stopped = await ask('Write a very long story.', false, cancel.signal, () => ++count === 10 && cancel.abort())
  expect(stopped.at(-1)).toMatchObject({ reason: 'stopped' })
  expect(stopped).toHaveLength(11)
  const again = performance.now()
  let first = 0
  await ask('Say hi.', false, undefined, () => (first ||= performance.now() - again))
  expect(first).toBeLessThan(5000)

  expect(await ask('word '.repeat(20_000))).toEqual([{ type: 'error', message: expect.stringContaining('too long') }])

  await engine.shutdown()
  expect(engine.status).toEqual({ state: 'none' })
  await expect(call(endpoint, 'GET', '/health')).rejects.toThrow()
})

it('reports a broken model and a missing engine', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))
  const path = join(dir, 'broken.gguf')
  writeFileSync(path, Buffer.concat([Buffer.from('GGUF\x03\0\0\0', 'latin1'), Buffer.alloc(4096, 0xff)]))
  for (const engine of [new Engine(resolve('engine')), new Engine(dir)]) {
    await engine.load(path)
    await settled(engine)
    expect(engine.status).toMatchObject({ state: 'failed' })
  }
  rmSync(dir, { recursive: true })
})

/** Kills only the engine started by this test, found by its port. */
function crash(engine: Engine) {
  const { port } = engine.endpoint!
  const pid =
    process.platform === 'win32'
      ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-NetTCPConnection -LocalPort ${port} -State Listen).OwningProcess`], { encoding: 'utf8' })
      : execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' })
  process.kill(Number(pid.trim()), 'SIGKILL')
}

it.skipIf(!model)('restarts after a crash, but not over and over', { timeout: 120_000 }, async () => {
  const seen: string[] = []
  const engine = new Engine(resolve('engine'), (s) => seen.push(s.state === 'loading' && s.recovering ? 'recovering' : s.state))
  await engine.load(model!)
  await settled(engine)

  // Crash in the middle of a reply: the reply ends with an error and the engine comes back.
  const events: ChatEvent[] = []
  await streamReply(engine.endpoint!, [{ role: 'user', content: 'Write a very long story.' }], false, new AbortController().signal, (e) => {
    events.push(e)
    if (events.length === 5) crash(engine)
  })
  expect(events.at(-1)).toEqual({ type: 'error', message: expect.stringContaining('stopped before') })
  await vi.waitFor(() => expect(seen).toEqual(['loading', 'ready', 'recovering', 'ready']), { timeout: 60_000 })

  crash(engine)
  await vi.waitFor(() => expect(engine.status).toMatchObject({ state: 'failed', message: expect.stringContaining('keeps stopping') }), { timeout: 10_000 })

  // Asking for it again starts afresh.
  await engine.load(model!)
  await settled(engine)
  expect(engine.status.state).toBe('ready')
  await engine.shutdown()
})

it.skipIf(!model)('recognises a download that was cut short', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))
  const part = Buffer.alloc(60_000_000)
  const file = openSync(model!, 'r')
  readSync(file, part, 0, part.length, 0)
  closeSync(file)
  writeFileSync(join(dir, 'part.gguf'), part)
  const engine = new Engine(resolve('engine'))
  await engine.load(join(dir, 'part.gguf'))
  await settled(engine)
  expect(engine.status).toMatchObject({ state: 'failed', message: expect.stringContaining('damaged or incomplete') })
  rmSync(dir, { recursive: true })
})

it('describes this computer', { timeout: 30_000 }, async () => {
  const hardware = await detectHardware(resolve('engine'))
  console.log(hardware)
  expect(hardware.ramMiB).toBeGreaterThan(1000)
  expect(hardware.diskFreeMiB).toBeGreaterThan(0)
  expect(await detectHardware('no-such-folder')).toMatchObject({ gpu: null, ramMiB: hardware.ramMiB })
})
