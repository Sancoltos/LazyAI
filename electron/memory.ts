// Memory across chats: learns facts between replies, and picks the relevant ones for each new message.
import { broaden, compare, describeFact, excerpt, findFacts, keywords, type Fact } from './facts'
import type { Endpoint } from './http'
import type { Store } from './store'
import type { Learned } from './types'

/** How long the user must be idle first. Long enough not to get in the way of a quick follow-up. */
const IDLE = 1500
/** Most facts added to one message by topic, on top of the user's name and reply preferences. */
const RELEVANT = 6
const STANDING = 10
/** Most facts given when the user asks what's remembered about them. */
const EVERYTHING = 40

/** "What do you know about me?", "do you remember me?", "who am I?" */
const ABOUT_ME = /\b(know|remember|learn(ed|t)?|memor\w+)\b[^.!?\n]{0,20}\b(about me|of me|remember me)\b|\bremember me\b|\bwho am i\b/i

type Job = { cancel: AbortController; undo: () => void }

export class Memory {
  #paused = false
  #job: Job | null = null
  #timer: NodeJS.Timeout | undefined

  constructor(
    private store: Store,
    private endpoint: () => Endpoint | null,
    private onLearned: (learned: Learned) => void = () => {},
    private idle = IDLE,
  ) {}

  get enabled(): boolean {
    return this.store.setting('memory') !== 'off'
  }

  /** While off, nothing is learned or used, and messages sent are never looked at later. */
  set enabled(on: boolean) {
    this.store.setSetting('memory', on ? 'on' : 'off')
    this.interrupt()
    if (!on) this.store.clearPending()
  }

  /** Facts to go with a new message, leaving out those the chat already contains. */
  recall(text: string, chat: number, used: number[]): number[] {
    if (!this.enabled) return []
    const fresh = (m: { id: number; chat: number | null }) => m.chat !== chat && !used.includes(m.id)
    if (ABOUT_ME.test(text)) return this.store.memories().filter(fresh).slice(-EVERYTHING).map((m) => m.id)
    const standing = this.store.standingMemories().filter(fresh).slice(0, STANDING)
    const terms = keywords(excerpt(text, 800)).slice(0, 60)
    // Direct matches come first, then related subjects if there's room.
    const direct = this.store.searchMemories(terms)
    const related = this.store.searchMemories(broaden(terms))
    const relevant = new Set([...direct, ...related].filter(fresh).map((m) => m.id))
    return [...new Set([...standing.map((m) => m.id), ...[...relevant].slice(0, RELEVANT)])]
  }

  /** Makes way for a reply. The engine does one thing at a time. */
  pause() {
    this.#paused = true
    this.interrupt()
  }

  resume() {
    this.#paused = false
    this.wake()
  }

  /** Looks for work soon, if nothing else is going on. */
  wake() {
    clearTimeout(this.#timer)
    if (!this.#paused) this.#timer = setTimeout(() => void this.#work(), this.idle)
  }

  /** Drops what's being worked on, to be started again later. */
  interrupt() {
    const job = this.#job
    this.#job = null
    job?.cancel.abort()
    job?.undo()
    this.wake()
  }

  add(text: string) {
    this.store.addMemory({ text, kind: 'other', topics: null }, null)
    this.wake()
  }

  edit(id: number, text: string) {
    this.store.editMemory(id, text)
    this.wake()
  }

  delete(id: number) {
    this.store.deleteMemory(id)
  }

  /** Forgets everything, including anything about to be learned from recent messages. */
  deleteAll() {
    this.interrupt()
    this.store.clearPending()
    this.store.deleteAllMemories()
  }

  async #work() {
    while (!this.#paused && !this.#job && this.enabled) {
      const endpoint = this.endpoint()
      if (!endpoint) return
      const cancel = new AbortController()
      const run = this.#next(cancel)
      if (!run) return
      try {
        await run(endpoint)
      } catch {
        // The engine stopped. Not tried again, in case this is what stopped it.
      }
      if (cancel.signal.aborted) return
      this.#job = null
    }
  }

  /** Takes the next piece of work off the list. It only goes back if it's interrupted. */
  #next(cancel: AbortController): ((endpoint: Endpoint) => Promise<void>) | null {
    const { signal } = cancel
    const message = this.store.takePendingMessage()
    if (message) {
      this.#job = { cancel, undo: () => this.store.setPending(message.id) }
      return async (endpoint) => {
        const facts = await findFacts(endpoint, message.content, signal)
        if (signal.aborted) return
        const texts = facts.filter((fact) => this.#learn(fact, message.chat)).map((fact) => fact.text)
        if (texts.length) this.onLearned({ chatId: message.chat, texts })
      }
    }
    const memory = this.store.takeUndescribedMemory()
    if (!memory) return null
    this.#job = { cancel, undo: () => this.store.describeMemory(memory.id, memory.text, { kind: memory.kind, topics: null }) }
    return async (endpoint) => {
      const found = await describeFact(endpoint, memory.text, signal)
      if (found && !signal.aborted) this.store.describeMemory(memory.id, memory.text, found)
    }
  }

  #learn(fact: Fact, chat: number): boolean {
    const known = this.store.memories()
    // People have one name, so a new one replaces the old.
    const name = fact.kind === 'name' && known.find((m) => m.kind === 'name')
    if (name && compare(fact.text, name.text) !== 'same') {
      this.store.replaceMemory(name.id, fact, chat)
      return true
    }
    let fuller: number | undefined
    for (const { id, text } of known) {
      const match = compare(fact.text, text)
      if (match === 'same') return false
      if (match === 'fuller') fuller ??= id
    }
    if (fuller === undefined) this.store.addMemory(fact, chat)
    else this.store.replaceMemory(fuller, fact, chat)
    return true
  }
}

/** Puts notes in front of a message. They go here, not at the top, so the engine can reuse earlier work. */
export function withNotes(message: string, notes: string[]): string {
  if (!notes.length) return message
  const list = notes.map((n) => `- ${/^the user\b/i.test(n) ? n : `The user says: ${n}`}`).join('\n')
  return `[What you know about the user:
${list}
Use this only where it helps with the message below, and otherwise don't mention it. If two facts disagree, the last one is right.]

${message}`
}
