// @vitest-environment node
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3-multiple-ciphers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Conversations } from './conversations'
import { broaden, checkFacts, compare, keywords } from './facts'
import { Memory, withNotes } from './memory'
import { MIGRATIONS, Store } from './store'
import type { Learned, MemoryKind } from './types'

const KEY = 'ab'.repeat(32)

describe('checkFacts', () => {
  const kept = (message: string, quote: string, fact: string, kind: MemoryKind = 'other') =>
    checkFacts([{ quote, fact, kind, topics: ['a', 'b', 'c'] }], message).length === 1

  it.each<[string, string, string, MemoryKind?]>([
    ["I'm allergic to peanuts, what can I eat?", "I'm allergic to peanuts", 'The user has a peanut allergy.'],
    ['i mostly work in Python and hate semicolons', 'mostly work in python', 'The user mostly works in Python.'],
    ['As a vegetarian, what should I cook?', 'As a vegetarian', 'The user is vegetarian.'],
    ['Hi! Call me Sam.', 'Call me Sam', "The user's name is Sam.", 'name'],
    ['Please always reply in French', 'always reply in French', 'The user wants replies in French.', 'replies'],
    ["Je m'appelle Claire et j'habite à Lyon.", "j'habite à Lyon", 'The user lives in Lyon.'],
    ["I don't eat meat, it's bad for me and I can't stand it", "I don't eat meat", 'The user does not eat meat.'],
  ])('keeps a real fact: %s', (...args) => expect(kept(...args)).toBe(true))

  it.each<[string, string, string, MemoryKind?]>([
    ['What is the capital of France?', 'I live in France', 'The user lives in France.'],
    ['Write a story about a sailor named Tom who loves rum', 'sailor named Tom', 'The user is a sailor named Tom.'],
    ['I want a story about a sailor', 'a sailor', 'The user has a character who is a sailor.'],
    ['Suggest three dinners for my family', 'three dinners for my family', 'The user is asking for three dinner suggestions.'],
    ['I need help with the garden', 'I need help', 'The user needs help with the garden.'],
    ['My password is hunter2', 'My password is hunter2', 'The user has hunter2 as a password.'],
    ['My card is 4111 1111 1111 1111', 'My card is 4111 1111 1111 1111', 'The user has card 4111 1111 1111 1111.'],
    ['I have a dog', 'I have a dog', 'The user has a dog named Rex.'],
    ['Fix the grammar in this for my friend: "My name is Olga and I live in Kyiv."', 'My name is Olga', "The user's name is Olga.", 'name'],
    ['Why is this in my code?\n```\n// I am Bob\n```', 'I am Bob', 'The user is Bob.', 'name'],
    ['Answer in one word: is the sky blue?', 'Answer in one word', 'The user wants one-word replies.', 'replies'],
    ['I like tea', 'I like tea', 'Tea is popular.'],
  ])('drops a bad one: %s', (...args) => expect(kept(...args)).toBe(false))

  it('copes with nonsense', () => expect(checkFacts(undefined, 'x')).toEqual([]))
})

it('spots facts it already knows', () => {
  const dog = 'The user has a dog named Rex.'
  expect(compare("The user's dog is called Rex.", dog)).toBe('same')
  expect(compare('The user has a dog named Rex who chews shoes.', dog)).toBe('fuller')
  expect(compare('The user has a cat.', dog)).toBe('different')
  expect(compare('The user is not vegetarian.', 'The user is vegetarian.')).toBe('fuller')
})

it('searches only for words that mean something', () => {
  expect(keywords('What should I cook for dinner tonight, please?')).toEqual(['cook', 'dinner', 'tonight'])
  expect(keywords('what is it?')).toEqual([])
  expect(broaden(['cooking'])).toContain('vegetarian')
  expect(broaden(['everest', 'catalogue'])).toEqual(['everest', 'catalogue'])
})

describe('Store', () => {
  let store: Store
  beforeEach(() => (store = new Store(':memory:', KEY)))
  afterEach(() => store.close())
  const add = (text: string, topics = '', kind: MemoryKind = 'other') => store.addMemory({ text, kind, topics }, null)
  const search = (question: string) => store.searchMemories(keywords(question)).map((m) => m.text)

  it('finds facts by topic as well as wording, and keeps up with changes', () => {
    add('The user is vegetarian.', 'food diet cooking recipes')
    add('The user has a dog named Rex.', 'pets animals')
    expect(search('What should I cook tonight?')).toEqual(['The user is vegetarian.'])
    expect(search('Which PETS are easy?')).toEqual(['The user has a dog named Rex.'])
    expect(search('What is the user manual for?')).toEqual([])
    expect(search('"cook" OR (rex* NEAR ^')).toHaveLength(2)
    const [first] = store.memories()
    store.editMemory(first.id, 'The user eats fish.')
    expect(search('cook')).toEqual([])
    expect(search('fish')).toEqual(['The user eats fish.'])
    store.deleteAllMemories()
    expect(search('fish rex')).toEqual([])
  })

  it('upgrades a database made before memory existed, without reading old messages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lazyai-test-'))
    const file = join(dir, 'a.db')
    const old = new Database(file)
    for (const p of ["cipher = 'sqlcipher'", 'legacy = 4', `key = "x'${KEY}'"`]) old.pragma(p)
    old.exec(MIGRATIONS[0])
    old.exec(`INSERT INTO chats VALUES (1, 'old', 0);
      INSERT INTO messages (chat, role, content) VALUES (1, 'user', 'I live in Leeds'), (1, 'assistant', 'Nice')`)
    old.pragma('user_version = 1')
    old.close()
    const chat = 1
    const upgraded = new Store(file, KEY)
    expect(upgraded.messages(chat)).toMatchObject([{ content: 'I live in Leeds', recalled: [] }, {}])
    expect(upgraded.takePendingMessage()).toBeUndefined()
    upgraded.addMemory({ text: 'The user keeps zanzibarquokkas.', kind: 'other', topics: 'zanzibarquokka' }, chat)
    upgraded.deleteChat(chat)
    expect(upgraded.memories()).toMatchObject([{ chat: null }])
    upgraded.close()
    expect(Buffer.concat(readdirSync(dir).map((f) => readFileSync(join(dir, f)))).includes('zanzibar')).toBe(false)
    rmSync(dir, { recursive: true })
  })
})

describe('Memory', () => {
  let server: Server
  let store: Store
  let memory: Memory
  let conversations: Conversations
  /** What the chat model was asked, and what was read for facts. */
  let asked: string[]
  let read: string[]
  let learned: Learned[]
  let facts: Record<string, [fact: string, kind: MemoryKind, topics: string]>
  let hold: ((res: ServerResponse) => boolean) | null

  beforeEach(async () => {
    asked = []
    read = []
    learned = []
    hold = null
    facts = {
      "I'm vegetarian": ['The user is vegetarian.', 'other', 'food diet cooking'],
      "I'm Sam": ["The user's name is Sam.", 'name', 'name'],
      "I'm Alex": ["The user's name is Alex.", 'name', 'name'],
    }
    server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      const { messages, response_format } = JSON.parse(body)
      const reply = (content: string) => res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
      const last = messages.at(-1).content as string
      if (!response_format) {
        asked.push(last)
        return reply('ok')
      }
      read.push(last)
      if (hold?.(res)) return
      const found = Object.entries(facts).filter(([quote]) => last.includes(quote))
      const answer = response_format.json_schema.schema.properties.facts
        ? { facts: found.map(([quote, [fact, kind, topics]]) => ({ quote, fact, kind, topics: topics.split(' ') })) }
        : { kind: 'other', topics: ['food', 'cooking', 'diet'] }
      reply(JSON.stringify(answer))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const endpoint = () => ({ port: (server.address() as AddressInfo).port, key: 'k' })
    store = new Store(':memory:', KEY)
    memory = new Memory(store, endpoint, (l) => learned.push(l), 5)
    conversations = new Conversations(store, endpoint, memory)
  })
  afterEach(() => (memory.pause(), server.closeAllConnections(), server.close(), store.close()))

  const send = async (text: string | null, chatId: number | null = null) => {
    let started = { chatId: 0, memories: [] as string[] }
    await conversations.send({ chatId, text, think: false }, (e) => e.type === 'started' && (started = e))
    return started
  }
  const texts = () => store.memories().map((m) => m.text)
  const quiet = () => new Promise((r) => setTimeout(r, 80))

  it('learns in one chat and uses it in another, only where relevant', async () => {
    const first = await send("I'm vegetarian. Hello!")
    await vi.waitFor(() => expect(learned).toEqual([{ chatId: first.chatId, texts: ['The user is vegetarian.'] }]))

    // Not repeated to the chat it came from.
    expect((await send('What should I cook?', first.chatId)).memories).toEqual([])
    expect((await send('How tall is Everest?')).memories).toEqual([])
    const second = await send('What should I cook?')
    expect(second.memories).toEqual(['The user is vegetarian.'])
    expect(asked.at(-1)).toContain('- The user is vegetarian.')
    expect(asked.at(-1)).toMatch(/\n\nWhat should I cook\?$/)

    // The saved chat shows the message as typed, and says what was used.
    expect(conversations.open(second.chatId)[0]).toMatchObject({ content: 'What should I cook?', memories: ['The user is vegetarian.'] })
    // Already in this chat, so not added again. A retry keeps it.
    expect((await send('And what else could I cook?', second.chatId)).memories).toEqual([])
    const third = await send('Any cooking tips?')
    expect((await send(null, third.chatId)).memories).toEqual(['The user is vegetarian.'])

    // Forgotten means gone from old chats' prompts too.
    memory.deleteAll()
    expect((await send(null, third.chatId)).memories).toEqual([])
    expect(asked.at(-1)).toBe('Any cooking tips?')
  })

  it('always mentions the name, and a new one replaces the old', async () => {
    await send("I'm Sam")
    await vi.waitFor(() => expect(texts()).toEqual(["The user's name is Sam."]))
    expect((await send('How tall is Everest?')).memories).toEqual(["The user's name is Sam."])
    await send("I'm Alex")
    await vi.waitFor(() => expect(texts()).toEqual(["The user's name is Alex."]))
    await send("I'm Alex, remember?")
    await vi.waitFor(() => expect(store.takePendingMessage()).toBeUndefined())
    expect(texts()).toHaveLength(1)
  })

  it('gives everything when asked what it knows', async () => {
    for (const text of ['The user has a dog.', 'The user lives in Leeds.']) store.addMemory({ text, kind: 'other', topics: '' }, null)
    expect((await send('What do you know about me?')).memories).toHaveLength(2)
    expect((await send('Do you remember me?')).memories).toHaveLength(2)
    expect((await send('What do you know about Peru?')).memories).toEqual([])
  })

  it('does nothing at all while off', async () => {
    store.addMemory({ text: 'The user is vegetarian.', kind: 'other', topics: 'cooking' }, null)
    memory.enabled = false
    expect((await send("I'm Sam. What should I cook?")).memories).toEqual([])
    memory.enabled = true
    memory.wake()
    await quiet()
    expect(read).toEqual([])
    expect((await send('What should I cook?')).memories).toEqual(['The user is vegetarian.'])
  })

  it('gives way to a new message, then picks up where it left off', async () => {
    const held: ServerResponse[] = []
    hold = (res) => !!held.push(res)
    const { chatId } = await send("I'm vegetarian")
    await vi.waitFor(() => expect(held).toHaveLength(1))
    hold = null
    await send('hello', chatId)
    expect(asked).toHaveLength(2)
    await vi.waitFor(() => expect(texts()).toEqual(['The user is vegetarian.']))
    expect(held[0].destroyed || held[0].closed).toBe(true)
    await vi.waitFor(() => expect(read).toEqual(["I'm vegetarian", "I'm vegetarian", 'hello']))
  })

  it('forgets what it was about to learn, and copes with a deleted chat', async () => {
    hold = () => true
    const { chatId } = await send("I'm vegetarian")
    await vi.waitFor(() => expect(read).toHaveLength(1))
    memory.interrupt()
    store.deleteChat(chatId)
    await send("I'm Sam")
    await vi.waitFor(() => expect(read).toHaveLength(2))
    memory.deleteAll()
    hold = null
    memory.wake()
    await quiet()
    expect(texts()).toEqual([])
    expect(read).toHaveLength(2)
  })

  it('does not try a message again if the engine fails on it', async () => {
    hold = (res) => !!res.destroy()
    await send("I'm vegetarian")
    await vi.waitFor(() => expect(read).toHaveLength(1))
    memory.wake()
    await quiet()
    expect(read).toHaveLength(1)
  })

  it('works out topics for facts the user writes', async () => {
    memory.add('I’m vegan')
    await vi.waitFor(() => expect(store.searchMemories(['cook'])).toHaveLength(1))
    await send('What should I cook?')
    expect(asked.at(-1)).toContain('- The user says: I’m vegan')
    memory.edit(store.memories()[0].id, 'I eat everything')
    await vi.waitFor(() => expect(store.searchMemories(['cook'])).toMatchObject([{ text: 'I eat everything' }]))
  })
})

it('leaves a message alone when there is nothing to add', () => expect(withNotes('hi', [])).toBe('hi'))
