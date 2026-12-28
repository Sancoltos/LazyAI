// Runs replies and saves them as they arrive. The database, not the window, holds the conversation.
import { streamReply } from './chat'
import type { Endpoint } from './http'
import { withNotes, type Memory } from './memory'
import type { Store } from './store'
import type { ChatEvent, ChatMessage, SavedMessage, SendRequest } from './types'

/** How often a reply in progress is saved, so that a crash loses very little. */
const SAVE_EVERY = 1000

export class Conversations {
  #active: { chat: number; cancel: AbortController; finished: Promise<void> } | null = null

  constructor(
    private store: Store,
    private endpoint: () => Endpoint | null,
    private memory: Memory,
  ) {}

  /** Answers a new message, or the last question again if `text` is null. One reply runs at a time. */
  async send({ chatId, text, think }: SendRequest, emit: (event: ChatEvent) => void): Promise<void> {
    while (this.#active) await this.stop()
    const known = chatId !== null && this.store.hasChat(chatId)
    let chat: number
    let reply: number
    if (text === null) {
      if (!known) return emit({ type: 'error', message: 'That chat no longer exists.' })
      chat = chatId
      const last = this.store.messages(chat).at(-1)
      if (last?.role === 'assistant') this.store.deleteMessage(last.id)
      reply = this.store.addReply(chat)
    } else {
      chat = known ? chatId : this.store.createChat(titleFor(text))
      const used = answered(this.store.messages(chat)).flatMap((m) => m.recalled)
      reply = this.store.addExchange(chat, text, { recalled: this.memory.recall(text, chat, used), pending: this.memory.enabled })
    }
    this.memory.pause()

    const cancel = new AbortController()
    // Memory resumes before the reply counts as finished, so the next one can pause it again.
    const finished = this.#run(chat, reply, think, cancel.signal, emit).finally(() => this.memory.resume())
    this.#active = { chat, cancel, finished }
    await finished
    if (this.#active?.cancel === cancel) this.#active = null
  }

  /** Stops the reply in progress, if any (or only if it's in the given chat), and waits until it's saved. */
  async stop(chat?: number) {
    const active = this.#active
    if (!active || (chat !== undefined && active.chat !== chat)) return
    active.cancel.abort()
    await active.finished
    if (this.#active === active) this.#active = null
  }

  async #run(chat: number, reply: number, think: boolean, signal: AbortSignal, emit: (event: ChatEvent) => void) {
    const history = this.store.messages(chat).slice(0, -1)
    const notes = this.#notes()
    emit({ type: 'started', chatId: chat, memories: notes(history.at(-1)?.recalled ?? []) })
    let content = ''
    let thinking = ''
    let saved = performance.now()
    const onEvent = (event: ChatEvent) => {
      if (event.type === 'text') content += event.text
      else if (event.type === 'thinking') thinking += event.text

      if (event.type === 'done')
        this.store.updateReply(reply, { content, thinking, reason: event.reason, speed: event.tokensPerSecond })
      else if (event.type === 'error') this.store.updateReply(reply, { content, thinking, error: event.message, reason: null })
      else if (performance.now() - saved > SAVE_EVERY) {
        saved = performance.now()
        this.store.updateReply(reply, { content, thinking })
      }
      emit(event)
    }

    const endpoint = this.endpoint()
    if (!endpoint) return onEvent({ type: 'error', message: 'The model isn’t ready yet.' })
    const prompt = answered(history).map(({ role, content, recalled }) => ({ role, content: withNotes(content, notes(recalled)) }))
    await streamReply(endpoint, prompt, think, signal, onEvent)
  }

  /** A saved chat as the interface sees it. */
  open(chat: number): SavedMessage[] {
    const notes = this.#notes()
    return this.store.messages(chat).map(({ id: _, recalled, ...message }) => ({ ...message, memories: notes(recalled) }))
  }

  /** Looks up facts as they are now, so edits apply to old chats and deleted facts are gone from them. */
  #notes(): (ids: number[]) => string[] {
    const known = this.memory.enabled ? this.store.memories() : []
    return (ids) => known.filter((m) => ids.includes(m.id)).map((m) => m.text)
  }
}

/** Leaves out questions that never got an answer: some models reject two user messages in a row. */
export function answered<T extends ChatMessage>(messages: T[]): T[] {
  const kept: T[] = []
  for (const message of messages) {
    if (message.role === 'user' && kept.at(-1)?.role === 'user') kept.pop()
    if (message.role === 'user' || message.content) kept.push(message)
  }
  return kept
}

export function titleFor(text: string): string {
  const line = text.trim().split('\n')[0].replace(/\s+/g, ' ')
  if (line.length <= 60) return line || 'New chat'
  return `${line.slice(0, 60).replace(/\s+\S*$/, '')}…`
}
