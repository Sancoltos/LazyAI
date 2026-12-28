import { beforeEach, expect, it, vi } from 'vitest'
import type { ChatEvent } from './api'

const sendMessage = vi.fn()
vi.mock('./api', () => ({ bridge: () => ({ sendMessage, stopGeneration: vi.fn() }) }))
const { Chat } = await import('./chat.svelte')

const answer = (...events: ChatEvent[]) =>
  sendMessage.mockImplementationOnce(async (_m, _t, on: (e: ChatEvent) => void) => events.forEach(on))
const done: ChatEvent = { type: 'done', reason: 'finished', tokensPerSecond: 50 }

beforeEach(() => sendMessage.mockReset())

it('collects a reply and sends the history with the next message', async () => {
  const chat = new Chat(() => {})
  answer({ type: 'thinking', text: 'hmm' }, { type: 'text', text: 'Hel' }, { type: 'text', text: 'lo' }, done)
  await chat.send('hi', false)
  const reply = chat.messages[1] as InstanceType<typeof import('./chat.svelte').Reply>
  expect(reply.blocks).toEqual(['<p>Hello</p>\n'])
  expect(reply.thinking).toBe('hmm')
  expect(chat.busy).toBe(false)

  answer(done)
  await chat.send('again', true)
  expect(sendMessage.mock.calls[1].slice(0, 2)).toEqual([
    [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'Hello' },
      { role: 'user', content: 'again' },
    ],
    true,
  ])
})

it('keeps partial text on failure, and drops unanswered messages from the history', async () => {
  const chat = new Chat(() => {})
  answer({ type: 'text', text: 'Part' }, { type: 'error', message: 'lost' })
  await chat.send('one', false)
  expect(chat.messages[1]).toMatchObject({ content: 'Part', error: 'lost', active: false })

  sendMessage.mockRejectedValueOnce('not ready')
  await chat.send('two', false)
  expect(chat.messages[3]).toMatchObject({ error: 'not ready', active: false })

  answer(done)
  await chat.send('three', false)
  expect(sendMessage.mock.calls[2][0].map((m: { content: string }) => m.content)).toEqual(['one', 'Part', 'three'])
})

it('asks the same question again after a failure', async () => {
  const chat = new Chat(() => {})
  answer({ type: 'text', text: 'Par' }, { type: 'error', message: 'crashed' })
  await chat.send('question', false)
  answer({ type: 'text', text: 'Full answer' }, done)
  await chat.retry(true)
  expect(sendMessage.mock.calls[1].slice(0, 2)).toEqual([[{ role: 'user', content: 'question' }], true])
  expect(chat.messages).toHaveLength(2)
  expect(chat.messages[1]).toMatchObject({ content: 'Full answer', error: '' })
})
