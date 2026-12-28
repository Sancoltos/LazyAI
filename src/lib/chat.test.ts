import { beforeEach, expect, it, vi } from 'vitest'
import type { ChatEvent, SendRequest } from './api'
import { groupByDate } from './dates'

const sendMessage = vi.fn()
vi.mock('./api', () => ({ bridge: () => ({ sendMessage, stopGeneration: vi.fn() }) }))
const { Chat } = await import('./chat.svelte')

const answer = (...events: ChatEvent[]) =>
  sendMessage.mockImplementationOnce(async (_: SendRequest, on: (e: ChatEvent) => void) => events.forEach(on))
const started: ChatEvent = { type: 'started', chatId: 7, memories: ['The user has a dog.'] }
const done: ChatEvent = { type: 'done', reason: 'finished', tokensPerSecond: 50 }

beforeEach(() => sendMessage.mockReset())

it('shows a reply and keeps using the same chat', async () => {
  const onSaved = vi.fn()
  const chat = new Chat(() => {}, onSaved)
  answer(started, { type: 'thinking', text: 'hmm' }, { type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }, done)
  await chat.send('hi', false)
  expect(chat.messages[1]).toMatchObject({ blocks: ['<p>Hello</p>\n'], thinking: 'hmm', note: '50 tokens/s' })
  expect(chat.messages[0]).toMatchObject({ content: 'hi', memories: ['The user has a dog.'] })
  expect(chat.busy).toBe(false)
  expect(onSaved).toHaveBeenCalledOnce()

  answer(started, done)
  await chat.send('again', true)
  expect(sendMessage.mock.calls.map((c) => c[0])).toEqual([
    { chatId: null, text: 'hi', think: false },
    { chatId: 7, text: 'again', think: true },
  ])
})

it('asks the same question again after a failure', async () => {
  const chat = new Chat()
  answer(started, { type: 'text', text: 'Par' }, { type: 'error', message: 'crashed' })
  await chat.send('question', false)
  expect(chat.messages[1]).toMatchObject({ blocks: ['<p>Par</p>\n'], error: 'crashed', active: false })
  answer(started, { type: 'text', text: 'Full answer' }, done)
  await chat.retry(true)
  expect(sendMessage.mock.calls[1][0]).toEqual({ chatId: 7, text: null, think: true })
  expect(chat.messages).toHaveLength(2)
  expect(chat.messages[1]).toMatchObject({ blocks: ['<p>Full answer</p>\n'], error: '' })
})

it('sends the text again if the message never got as far as being saved', async () => {
  const chat = new Chat()
  sendMessage.mockRejectedValueOnce(new Error('x'))
  await chat.send('question', false)
  expect(chat.messages[1]).toMatchObject({ error: expect.stringContaining('went wrong'), active: false })
  answer(started, done)
  await chat.retry(false)
  expect(sendMessage.mock.calls[1][0]).toEqual({ chatId: null, text: 'question', think: false })
})

it('shows saved chats as they were', () => {
  const chat = new Chat()
  const saved = { thinking: '', error: '', reason: null, speed: null, memories: [] as string[] }
  chat.show(3, [
    { ...saved, role: 'user', content: '**hi**', memories: ['fact'] },
    { ...saved, role: 'assistant', content: '**yo**', thinking: 't', reason: 'stopped' },
    { ...saved, role: 'user', content: 'x' },
    { ...saved, role: 'assistant', content: '', error: 'crashed' },
  ])
  expect(chat.busy).toBe(false)
  expect(chat.messages).toMatchObject([
    { content: '**hi**', memories: ['fact'] },
    { blocks: ['<p><strong>yo</strong></p>\n'], thinking: 't', note: 'Stopped' },
    { content: 'x' },
    { blocks: [], error: 'crashed' },
  ])
})

it('groups chats by calendar day', () => {
  const now = new Date(2026, 11, 27, 1, 0)
  const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime()
  const chats = [at(27, 0), at(26, 23), at(21), at(5), at(-60)].map((updated, id) => ({ id, title: '', updated }))
  expect(groupByDate(chats, now).map((g) => [g.label, g.chats.map((c) => c.id)])).toEqual([
    ['Today', [0]],
    ['Yesterday', [1]],
    ['Last 7 days', [2]],
    ['Last 30 days', [3]],
    ['Older', [4]],
  ])
  expect(groupByDate([])).toEqual([])
})
