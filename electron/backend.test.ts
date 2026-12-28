// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { streamReply } from './chat'
import { explainExit } from './engine'
import { checkModelFile } from './gguf'
import type { ChatEvent } from './types'

vi.mock('electron', () => ({}))
const { resolveAsset } = await import('./window')

describe('checkModelFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))
  afterEach(() => rmSync(join(dir, 'm.gguf'), { force: true }))
  const check = (bytes: string) => {
    writeFileSync(join(dir, 'm.gguf'), bytes, 'latin1')
    return checkModelFile(join(dir, 'm.gguf'))
  }

  it('accepts supported versions and explains everything else', async () => {
    expect(await check('GGUF\x03\0\0\0rest')).toBeNull()
    expect(await check('GGUF\x02\0\0\0rest')).toBeNull()
    expect(await check('<!DOCTYPE html>')).toContain('isn’t a GGUF')
    expect(await check('')).toContain('isn’t a GGUF')
    expect(await check('GGUF\x09\0\0\0')).toContain('version 9')
    expect(await checkModelFile(join(dir, 'missing.gguf'))).toContain('no longer exists')
  })
})

it('explains why the engine stopped', () => {
  expect(explainExit(false, 'vk::Device::allocateMemory: ErrorOutOfDeviceMemory')).toContain('more memory')
  expect(explainExit(false, "unknown model architecture: 'foo'")).toContain('doesn’t support')
  expect(explainExit(false, 'data is not within the file bounds')).toContain('damaged or incomplete')
  expect(explainExit(false, '')).toContain('couldn’t be loaded')
  expect(explainExit(true, '')).toContain('stopped unexpectedly')
})

it('only serves files from the interface folder', () => {
  const root = resolve('ui')
  expect(resolveAsset(root, 'app://lazyai/')).toBe(join(root, 'index.html'))
  expect(resolveAsset(root, 'app://lazyai/assets/a.js')).toBe(join(root, 'assets', 'a.js'))
  for (const url of [
    'app://lazyai/..%2f..%2fpackage.html',
    'app://lazyai/..%5c..%5csecret.js',
    'app://lazyai/%',
    'app://lazyai/secret.sqlite',
    'app://lazyai.evil/a.js',
    'file:///C:/a.html',
    'https://example.com/a.js',
  ])
    expect(resolveAsset(root, url), url).toBeNull()
})

describe('streamReply', () => {
  let server: Server | undefined
  afterEach(() => (server?.closeAllConnections(), server?.close()))

  /** Serves one canned response, cut into pieces of `size` bytes. */
  async function reply(body: string, { status = 200, size = 1e6, hold = false, cancelAfter = 0 } = {}) {
    let closed = false
    server = createServer(async (req, res) => {
      res.on('close', () => (closed = true))
      req.resume()
      res.writeHead(status)
      const bytes = Buffer.from(body)
      for (let i = 0; i < bytes.length; i += size) {
        res.write(bytes.subarray(i, i + size))
        await new Promise(setImmediate)
      }
      if (!hold) res.end()
    })
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r))
    const port = (server.address() as AddressInfo).port
    const events: ChatEvent[] = []
    const cancel = new AbortController()
    if (cancelAfter) setTimeout(() => cancel.abort(), cancelAfter)
    await streamReply({ port, key: 'k' }, [], false, cancel.signal, (e) => events.push(e))
    return { events, isClosed: () => closed }
  }
  const delta = (d: object, more = {}) => `data: ${JSON.stringify({ choices: [{ delta: d }], ...more })}\n\n`

  it('streams text and thinking, however the bytes are split', async () => {
    const body =
      delta({ role: 'assistant', content: null }) +
      delta({ reasoning_content: 'hmm' }) +
      delta({ content: 'héllo 👋' }) +
      `data: {"choices":[{"delta":{},"finish_reason":"length"}],"timings":{"predicted_per_second":42.5}}\r\n\r\n` +
      'data: [DONE]\n\n'
    for (const size of [1, 7, 1e6]) {
      expect((await reply(body, { size })).events).toEqual([
        { type: 'thinking', text: 'hmm' },
        { type: 'text', text: 'héllo 👋' },
        { type: 'done', reason: 'length', tokensPerSecond: 42.5 },
      ])
      server!.close()
    }
  })

  it('treats a cut-off reply as an error', async () => {
    const { events } = await reply(delta({ content: 'Hi' }))
    expect(events).toEqual([{ type: 'text', text: 'Hi' }, { type: 'error', message: expect.stringContaining('lost') }])
  })

  it('explains a full context', async () => {
    const { events } = await reply('{"error":{"type":"exceed_context_size_error","message":"x"}}', { status: 400 })
    expect(events).toEqual([{ type: 'error', message: expect.stringContaining('too long') }])
  })

  it('stops an open stream and hangs up on the engine', async () => {
    const { events, isClosed } = await reply(delta({ content: 'Hi' }), { hold: true, cancelAfter: 150 })
    expect(events).toEqual([{ type: 'text', text: 'Hi' }, { type: 'done', reason: 'stopped', tokensPerSecond: null }])
    await vi.waitFor(() => expect(isClosed()).toBe(true))
  })
})
