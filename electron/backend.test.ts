// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { CATALOG, pageFor } from './catalog'
import { streamReply } from './chat'
import { explainExit } from './engine'
import { checkModelFile } from './gguf'
import { parseGpu } from './hardware'
import { Library } from './library'
import { suggest } from './suggest'
import type { ChatEvent, Hardware } from './types'

vi.mock('electron', () => ({}))
const { resolveAsset } = await import('./window')

describe('checkModelFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))
  afterAll(() => rmSync(dir, { recursive: true }))
  const check = (bytes: Buffer | string, name = 'm.gguf', ...memory: [number?, number?]) => {
    writeFileSync(join(dir, name), bytes, 'latin1')
    return checkModelFile(join(dir, name), ...memory)
  }
  /** A GGUF header with the given text facts. */
  const gguf = (facts: Record<string, string>, version = 3) => {
    const text = (s: string) => {
      const length = Buffer.alloc(8)
      length.writeBigUInt64LE(BigInt(Buffer.byteLength(s)))
      return Buffer.concat([length, Buffer.from(s)])
    }
    const head = Buffer.alloc(24)
    head.write('GGUF')
    head.writeUInt32LE(version, 4)
    head.writeBigUInt64LE(BigInt(Object.keys(facts).length), 16)
    return Buffer.concat([head, ...Object.entries(facts).flatMap(([k, v]) => [text(k), Buffer.from([8, 0, 0, 0]), text(v)])])
  }
  const chat = gguf({ 'general.architecture': 'qwen35', 'general.type': 'model' })

  it('accepts chat models', async () => {
    expect(await check(chat)).toBeNull()
    expect(await check(gguf({ 'general.architecture': 'llama' }, 2))).toBeNull()
    expect(await check(chat, 'big-00001-of-00003.gguf')).toBeNull()
  })

  it('explains files that aren’t usable', async () => {
    expect(await check('<!DOCTYPE html>')).toContain('isn’t a GGUF')
    expect(await check('')).toContain('isn’t a GGUF')
    expect(await check('GGUF\x03\0\0\0')).toContain('damaged or incomplete')
    expect(await check(gguf({}, 9))).toContain('version 9')
    expect(await check(gguf({ 'general.architecture': 'clip', 'general.type': 'mmproj' }))).toContain('add-on')
    expect(await check(gguf({ 'general.architecture': 'nomic-bert' }))).toContain('isn’t a chat model')
    expect(await check(gguf({ 'general.architecture': 'llama', 'general.type': 'adapter' }))).toContain('isn’t a chat model')
    expect(await check(chat, 'big-00002-of-00003.gguf')).toContain('choose part 1')
    expect(await checkModelFile(join(dir, 'missing.gguf'))).toContain('no longer exists')
    expect(await checkModelFile(dir)).toMatch(/folder|allowed/)
  })

  it('refuses a model bigger than all the memory there is', async () => {
    const file = Buffer.concat([chat, Buffer.alloc(3 * 1024 * 1024)])
    expect(await check(file, 'm.gguf', 0, 1024 * 1024)).toContain('too big for this computer')
    expect(await check(file, 'm.gguf', 8, 1024 * 1024)).toBeNull()
  })
})

describe('parseGpu', () => {
  const nvidia = '0.1 D ggml_vulkan: 0 = NVIDIA GeForce RTX 3060 Laptop GPU (NVIDIA) | uma: 0 | rebar: 1 | fp16: 1\n'
  const intel = '0.1 D ggml_vulkan: 1 = Intel(R) UHD Graphics (Intel Corporation) | uma: 1 | rebar: 1 | fp16: 1\r\n'
  it('picks the real graphics card over built-in graphics', () => {
    const list = 'Available devices:\r\n  Vulkan0: NVIDIA GeForce RTX 3060 Laptop GPU (5994 MiB, 5226 MiB free)\r\n  Vulkan1: Intel(R) UHD Graphics (8042 MiB, 7384 MiB free)\r\n'
    expect(parseGpu(nvidia + intel + list)).toEqual({ name: 'NVIDIA GeForce RTX 3060 Laptop GPU', memoryMiB: 5994, sharesRam: false })
  })
  it('falls back to the processor when there is nothing better', () => {
    expect(parseGpu('ggml_vulkan: 0 = Intel(R) UHD Graphics (Intel) | uma: 1 | x\n  Vulkan0: Intel(R) UHD Graphics (8042 MiB, 7384 MiB free)\n')).toBeNull()
    expect(parseGpu('')).toBeNull()
  })
  it('recognises a Mac', () => {
    expect(parseGpu('  MTL0: Apple M4 (12124 MiB, 12123 MiB free)\n')).toMatchObject({ name: 'Apple M4', sharesRam: true })
  })
})

describe('suggest', () => {
  const pc = (ramGB: number, vramGB = 0, more: Partial<Hardware> = {}): Hardware => ({
    cpu: 'CPU', ramMiB: ramGB * 1024, diskFreeMiB: 500_000,
    gpu: vramGB ? { name: 'GPU', memoryMiB: vramGB * 1024, sharesRam: false } : null, ...more,
  })
  const ids = (h: Hardware) => Object.fromEntries(suggest(h).list.map((s) => [s.kind, s.id]))

  it.each<[string, Hardware, Record<string, string>]>([
    ['6 GB card, 16 GB RAM', pc(16, 6), { best: 'qwen3.5-4b', smaller: 'qwen3.5-2b', larger: 'gemma-4-12b' }],
    ['8 GB card, 16 GB RAM', pc(16, 8), { best: 'qwen3.5-9b', smaller: 'qwen3.5-4b', larger: 'gpt-oss-20b' }],
    ['24 GB card, 64 GB RAM', pc(64, 24), { best: 'qwen3.8-27b', smaller: 'gemma-4-12b' }],
    ['no card, 16 GB RAM', pc(16), { best: 'qwen3.5-4b', smaller: 'qwen3.5-2b', larger: 'qwen3.5-9b' }],
    ['no card, 8 GB RAM', pc(8), { best: 'qwen3.5-2b', smaller: 'qwen3.5-0.8b' }],
    ['no card, 4 GB RAM', pc(4), { best: 'qwen3.5-0.8b' }],
    ['16 GB Mac', pc(16, 0, { gpu: { name: 'Apple M4', memoryMiB: 12124, sharesRam: true } }), { best: 'gemma-4-12b', smaller: 'qwen3.5-4b' }],
  ])('%s', (_, hardware, expected) => expect(ids(hardware)).toEqual(expected))

  it('never suggests more than the computer has, whatever its size', () => {
    for (let ram = 2; ram <= 128; ram += 2)
      for (const vram of [0, 2, 4, 6, 8, 10, 12, 16, 24, 32])
        for (const s of suggest(pc(ram, vram)).list) expect(s.memoryMiB, `${ram}/${vram} ${s.id}`).toBeLessThan((ram * 0.5 + vram) * 1024)
  })

  it('says why when something limits the choice', () => {
    expect(suggest(pc(16)).note).toContain('No supported graphics card')
    const low = suggest(pc(16, 6, { diskFreeMiB: 8000 }))
    expect(low.note).toContain('low on space')
    expect(low.list.map((s) => s.id)).toEqual(['qwen3.5-4b', 'qwen3.5-2b'])
    expect(suggest(pc(1)).list).toEqual([])
    expect(suggest(pc(1)).note).toContain('less memory')
  })

  it('links to the exact file on Hugging Face', () => {
    for (const m of CATALOG) expect(pageFor(m)).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/blob\/main\/[\w.-]+\.gguf$/)
  })
})

it('remembers linked models, and survives a damaged settings file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))
  const file = join(dir, 'new', 'models.json')
  const a = join(dir, 'a.gguf')
  writeFileSync(a, 'abc')
  new Library(file).use(a)
  new Library(file).use(join(dir, 'gone.gguf'))

  const library = new Library(file)
  const list = await library.list()
  expect(list).toMatchObject([{ name: 'a', bytes: 3, current: false }, { name: 'gone', bytes: null, current: true }])
  expect(library.find(list[0].id)).toBe(a)
  expect(library.find('../../etc/passwd')).toBeUndefined()
  library.forget(join(dir, 'gone.gguf'))
  expect(new Library(file).current).toBeNull()

  writeFileSync(file, '{"models": 5')
  expect(await new Library(file).list()).toEqual([])
  rmSync(dir, { recursive: true })
})

it('explains why the engine stopped', () => {
  expect(explainExit(false, 'vk::Device::allocateMemory: ErrorOutOfDeviceMemory')).toContain('more memory')
  expect(explainExit(false, "unknown model architecture: 'foo'")).toContain('doesn’t support')
  expect(explainExit(false, 'data is not within the file bounds')).toContain('damaged or incomplete')
  expect(explainExit(false, '')).toContain('couldn’t be loaded')
  expect(explainExit(true, '')).toContain('keeps stopping')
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
    expect(events).toEqual([{ type: 'text', text: 'Hi' }, { type: 'error', message: expect.stringContaining('stopped before') }])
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
