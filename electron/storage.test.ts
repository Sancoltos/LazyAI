// @vitest-environment node
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answered, Conversations, titleFor } from './conversations'
import { Library } from './library'
import { Memory } from './memory'
import { Store } from './store'
import type { ChatEvent } from './types'
import { openVault, setAside, type KeyStorage } from './vault'

const KEY = 'ab'.repeat(32)
const SECRET = 'my-very-secret-question'
let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))

/** Stands in for the system's key storage. */
const keys: KeyStorage = {
  available: async () => true,
  protect: async (text) => Buffer.from(text).map((b) => b ^ 0x5a) as Buffer,
  unprotect: async (data) => Buffer.from(data.map((b) => b ^ 0x5a)).toString(),
  settled: async () => {},
}
/** Every byte in every file in the folder. */
const onDisk = () => Buffer.concat(readdirSync(dir).map((f) => readFileSync(join(dir, f))))

describe('Store', () => {
  it('writes nothing readable to disk, and opens only with the right key', () => {
    const file = join(dir, 'a.db')
    const store = new Store(file, KEY)
    const chat = store.createChat(SECRET)
    store.updateReply(store.addExchange(chat, SECRET), { content: SECRET, thinking: SECRET })
    store.useModel(`C:/${SECRET}.gguf`)
    // Checked while open too, when recent changes are in the journal.
    expect(readdirSync(dir)).toContain('a.db-wal')
    expect(onDisk().includes(SECRET)).toBe(false)
    expect(onDisk().includes('SQLite format 3')).toBe(false)
    expect(onDisk().includes('CREATE TABLE')).toBe(false)
    store.close()
    expect(onDisk().includes(SECRET)).toBe(false)

    expect(() => new Store(file, 'cd'.repeat(32))).toThrow()
    const again = new Store(file, KEY)
    expect(again.chats()).toMatchObject([{ id: chat, title: SECRET }])
    expect(again.messages(chat)).toMatchObject([
      { role: 'user', content: SECRET },
      { role: 'assistant', content: SECRET, thinking: SECRET, reason: 'stopped' },
    ])
    again.close()
  })

  it('deletes a chat with its messages, and leaves the others', () => {
    const store = new Store(join(dir, 'a.db'), KEY)
    const [a, b] = [store.createChat('a'), store.createChat('b')]
    store.addExchange(a, 'x')
    store.addExchange(b, 'y')
    store.deleteChat(a)
    expect(store.messages(a)).toEqual([])
    expect(store.chats().map((c) => c.title)).toEqual(['b'])
    expect(store.messages(b)).toHaveLength(2)
    store.renameChat(b, 'new name')
    expect(store.chats()[0].title).toBe('new name')
    store.deleteAllChats()
    expect(store.chats()).toEqual([])
    // A deleted chat's id is never given to a new one.
    expect(store.createChat('c')).toBeGreaterThan(b)
    store.close()
  })

  it('stays quick with a lot of history', () => {
    const store = new Store(join(dir, 'a.db'), KEY)
    for (let i = 0; i < 500; i++) store.addExchange(store.createChat(`chat ${i}`), 'question '.repeat(50))
    const start = performance.now()
    expect(store.chats()).toHaveLength(500)
    expect(performance.now() - start).toBeLessThan(100)
    store.close()
  })
})

describe('openVault', () => {
  it('creates a key once and keeps chats between launches', async () => {
    const first = await openVault(dir, keys)
    expect(first.status).toEqual({ problem: null, canReset: false })
    first.store.createChat('kept')
    first.store.close()
    const second = await openVault(dir, keys)
    expect(second.store.chats()).toMatchObject([{ title: 'kept' }])
    second.store.close()
    expect(readdirSync(dir).sort()).toEqual(['lazyai.db', 'lazyai.key'])
  })

  it('starts cleanly after a crash in the first seconds, before the key was safe', async () => {
    const unsettled = { ...keys, settled: () => new Promise<void>(() => {}) }
    const first = await openVault(dir, unsettled)
    first.store.createChat('early')
    first.store.close()
    expect(existsSync(join(dir, 'lazyai.key'))).toBe(false)

    // Closed normally: the key still works, and is confirmed this time.
    const second = await openVault(dir, keys)
    expect(second.store.chats()).toMatchObject([{ title: 'early' }])
    second.store.close()
    await vi.waitFor(() => expect(existsSync(join(dir, 'lazyai.key'))).toBe(true))

    // Crashed: the key is useless, so begin again without alarming anyone.
    setAside(dir)
    ;(await openVault(dir, unsettled)).store.close()
    let fails = true
    const broken = { ...keys, unprotect: (d: Buffer) => (fails ? ((fails = false), Promise.reject(new Error('lost'))) : keys.unprotect(d)) }
    const third = await openVault(dir, broken)
    expect(third.status).toEqual({ problem: null, canReset: false })
    expect(third.store.chats()).toEqual([])
    third.store.close()
  })

  it('still works, without saving, when there is nowhere safe for a key', async () => {
    const { store, status } = await openVault(dir, { ...keys, available: async () => false })
    expect(status).toMatchObject({ problem: expect.stringContaining('won’t be saved'), canReset: false })
    store.addExchange(store.createChat('temporary'), 'x')
    expect(store.chats()).toHaveLength(1)
    store.close()
    expect(readdirSync(dir)).toEqual([])
  })

  it.each<[string, () => void, KeyStorage]>([
    ['the key can’t be unlocked', () => {}, { ...keys, unprotect: () => Promise.reject(new Error('denied')) }],
    ['the key is missing', () => rmSync(join(dir, 'lazyai.key')), keys],
    ['the key is wrong', () => writeFileSync(join(dir, 'lazyai.key'), Buffer.from('cd'.repeat(32)).map((b) => b ^ 0x5a)), keys],
    ['the database is damaged', () => writeFileSync(join(dir, 'lazyai.db'), Buffer.alloc(8192, 7)), keys],
  ])('never loses chats when %s', async (_, damage, storage) => {
    const first = await openVault(dir, keys)
    first.store.createChat('precious')
    first.store.close()
    damage()
    const before = readFileSync(join(dir, 'lazyai.db'))

    const { store, status } = await openVault(dir, storage)
    expect(status).toMatchObject({ problem: expect.any(String), canReset: true })
    store.close()
    expect(readFileSync(join(dir, 'lazyai.db')).equals(before)).toBe(true)

    // Starting fresh moves the old files rather than deleting them.
    setAside(dir)
    const fresh = await openVault(dir, keys)
    expect(fresh.status.problem).toBeNull()
    expect(fresh.store.chats()).toEqual([])
    fresh.store.close()
    const old = readdirSync(dir).find((f) => /^locked-\d+-lazyai\.db$/.test(f))!
    expect(readFileSync(join(dir, old)).equals(before)).toBe(true)
  })
})

it('keeps linked models in the database, and brings in the old list', async () => {
  const store = new Store(':memory:', KEY)
  const library = new Library(store)
  const a = join(dir, 'a.gguf')
  const old = join(dir, 'models.json')
  writeFileSync(a, 'abc')
  writeFileSync(old, JSON.stringify({ models: [a, join(dir, 'gone.gguf')], current: a }))
  library.importOld(old)
  expect(existsSync(old)).toBe(false)

  const list = await library.list()
  expect(list).toHaveLength(2)
  expect(list).toContainEqual({ id: expect.any(String), name: 'a', bytes: 3, current: true })
  expect(list).toContainEqual({ id: expect.any(String), name: 'gone', bytes: null, current: false })
  expect(library.find(list.find((m) => m.name === 'a')!.id)).toBe(a)
  expect(library.find('../../etc/passwd')).toBeUndefined()
  library.forget(a)
  expect(library.current).toBeNull()

  writeFileSync(old, '{"models": 5')
  library.importOld(old)
  expect(await library.list()).toHaveLength(1)
})

describe('Conversations', () => {
  let server: Server
  let prompts: { role: string; content: string }[][]
  let respond: (res: ServerResponse) => void
  let store: Store
  let conversations: Conversations
  const text = (t: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`
  const finish = (res: ServerResponse, t: string) => res.end(`${text(t)}data: [DONE]\n\n`)

  beforeEach(async () => {
    prompts = []
    respond = (res) => finish(res, 'answer')
    server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      prompts.push(JSON.parse(body).messages.slice(1))
      respond(res)
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    store = new Store(':memory:', KEY)
    const endpoint = () => ({ port: (server.address() as AddressInfo).port, key: 'k' })
    conversations = new Conversations(store, endpoint, new Memory(store, () => null))
  })
  afterEach(() => (server.closeAllConnections(), server.close(), store.close()))

  const send = async (chatId: number | null, question: string | null) => {
    const events: ChatEvent[] = []
    await conversations.send({ chatId, text: question, think: false }, (e) => events.push(e))
    return events
  }

  it('saves an exchange and sends the history next time', async () => {
    const events = await send(null, 'first question')
    const { chatId } = events[0] as { chatId: number }
    expect(events.map((e) => e.type)).toEqual(['started', 'text', 'done'])
    await send(chatId, 'second')
    expect(prompts[1]).toEqual([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'second' },
    ])
    expect(store.chats()).toMatchObject([{ id: chatId, title: 'first question' }])
    expect(store.messages(chatId).map((m) => [m.role, m.content, m.reason])).toEqual([
      ['user', 'first question', null],
      ['assistant', 'answer', 'finished'],
      ['user', 'second', null],
      ['assistant', 'answer', 'finished'],
    ])
  })

  it('saves a reply that fails, and replaces it on retry', async () => {
    respond = (res) => res.end(text('par'))
    const { chatId } = (await send(null, 'q'))[0] as { chatId: number }
    expect(store.messages(chatId)[1]).toMatchObject({ content: 'par', error: expect.stringContaining('stopped before') })
    respond = (res) => finish(res, 'whole')
    await send(chatId, null)
    expect(prompts[1]).toEqual([{ role: 'user', content: 'q' }])
    expect(store.messages(chatId).map((m) => m.content)).toEqual(['q', 'whole'])
  })

  it('stops and saves a reply before starting another, even if asked twice at once', async () => {
    respond = (res) => res.write(text('partial'))
    const seen: ChatEvent[] = []
    const first = conversations.send({ chatId: null, text: 'a', think: false }, (e) => seen.push(e))
    await vi.waitFor(() => expect(seen.at(-1)).toMatchObject({ type: 'text' }))
    respond = (res) => finish(res, 'done')
    await Promise.all([first, send(null, 'b'), send(null, 'c')])
    expect(seen.at(-1)).toMatchObject({ type: 'done', reason: 'stopped' })
    const saved = Object.fromEntries(store.chats().map((c) => [c.title, store.messages(c.id)[1]]))
    expect(saved.a).toMatchObject({ content: 'partial', reason: 'stopped' })
    expect(saved.c).toMatchObject({ content: 'done', reason: 'finished' })
  })

  it('saves a long reply as it goes', async () => {
    respond = (res) => {
      res.write(text('one '))
      setTimeout(() => res.write(text('two ')), 1100)
    }
    let chat = 0
    const running = conversations.send({ chatId: null, text: 'q', think: false }, (e) => e.type === 'started' && (chat = e.chatId))
    await vi.waitFor(() => expect(store.messages(chat)[1]).toMatchObject({ content: 'one two ', reason: 'stopped' }), { timeout: 3000 })
    await conversations.stop()
    await running
  })

  it('copes with a chat deleted while it is being answered', async () => {
    respond = (res) => res.write(text('x'))
    const seen: ChatEvent[] = []
    const running = conversations.send({ chatId: null, text: 'q', think: false }, (e) => seen.push(e))
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    const { chatId } = seen[0] as { chatId: number }
    await conversations.stop(chatId + 1)
    expect(seen).toHaveLength(2)
    await conversations.stop(chatId)
    store.deleteChat(chatId)
    await running
    expect(store.chats()).toEqual([])
    expect((await send(chatId, null)).at(-1)).toMatchObject({ type: 'error' })
  })
})

it('leaves unanswered questions out of the prompt', () => {
  const m = (role: 'user' | 'assistant', content: string) => ({ role, content })
  expect(answered([m('user', 'a'), m('assistant', ''), m('user', 'b'), m('assistant', 'B'), m('user', 'c')])).toEqual([
    m('user', 'b'),
    m('assistant', 'B'),
    m('user', 'c'),
  ])
})

it('names chats after their first line', () => {
  expect(titleFor('  Hello   there\nmore')).toBe('Hello there')
  const long = titleFor('word '.repeat(40))
  expect(long.length).toBeLessThanOrEqual(61)
  expect(long).toMatch(/word…$/)
  expect(titleFor('x'.repeat(200))).toBe(`${'x'.repeat(60)}…`)
})
