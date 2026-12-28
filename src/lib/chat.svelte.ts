import { bridge, type ChatEvent, type SavedMessage } from './api'
import { MarkdownStream } from './markdown'

export class UserMessage {
  readonly role = 'user'
  /** Remembered facts that went with this message. */
  memories = $state.raw<string[]>([])

  constructor(readonly content: string, memories: string[] = []) {
    this.memories = memories
  }
}

export class Reply {
  readonly role = 'assistant'
  blocks = $state.raw<string[]>([])
  thinking = $state('')
  note = $state('')
  error = $state('')
  active = $state(true)

  #markdown = new MarkdownStream()
  #newText = ''
  #newThinking = ''
  #frame = 0

  constructor(private onDraw: () => void) {}

  static saved(m: SavedMessage): Reply {
    const reply = new Reply(() => {})
    reply.#newText = m.content
    reply.#newThinking = m.thinking
    if (m.error) reply.#end({ type: 'error', message: m.error })
    else reply.#end({ type: 'done', reason: m.reason ?? 'finished', tokensPerSecond: m.speed })
    return reply
  }

  handle(event: ChatEvent) {
    if (!this.active || event.type === 'started') return
    if (event.type === 'text') this.#newText += event.text
    else if (event.type === 'thinking') this.#newThinking += event.text
    else return this.#end(event)
    // Tokens can arrive faster than the screen refreshes, so draw once per frame.
    this.#frame ||= requestAnimationFrame(() => this.#draw())
  }

  #draw() {
    this.#frame = 0
    if (this.#newThinking) {
      this.thinking += this.#newThinking
      this.#newThinking = ''
    }
    if (this.#newText) {
      this.#markdown.push(this.#newText)
      this.#newText = ''
      this.blocks = this.#markdown.blocks
    }
    this.onDraw()
  }

  #end(event: Extract<ChatEvent, { type: 'done' | 'error' }>) {
    if (this.#frame) cancelAnimationFrame(this.#frame)
    this.#draw()
    this.#markdown.finish()
    this.blocks = this.#markdown.blocks
    this.active = false
    if (event.type === 'error') this.error = event.message
    else if (event.reason === 'stopped') this.note = 'Stopped'
    else if (event.reason === 'length') this.note = 'Cut off: the conversation has filled the model’s memory. Start a new chat to carry on.'
    else if (event.tokensPerSecond) this.note = `${event.tokensPerSecond.toFixed(0)} tokens/s`
    this.onDraw()
  }
}

/** One conversation on screen. The app keeps the real copy, so this only shows it. */
export class Chat {
  /** Null until the first message is sent. */
  id = $state<number | null>(null)
  messages = $state.raw<(UserMessage | Reply)[]>([])
  busy = $derived.by(() => {
    const last = this.messages.at(-1)
    return last?.role === 'assistant' && last.active
  })

  constructor(
    private onDraw: (chat: Chat) => void = () => {},
    /** Called when the chat list needs refreshing. */
    private onSaved: () => void = () => {},
  ) {}

  show(id: number, saved: SavedMessage[]) {
    this.id = id
    this.messages = saved.map((m) => (m.role === 'user' ? new UserMessage(m.content, m.memories) : Reply.saved(m)))
  }

  send(text: string, think: boolean) {
    return this.#ask([...this.messages, new UserMessage(text)], text, think)
  }

  /** Asks the last question again in place of the reply that failed. */
  retry(think: boolean) {
    const [question, reply] = this.messages.slice(-2)
    if (question?.role !== 'user' || reply?.role !== 'assistant' || reply.active) return
    return this.#ask(this.messages.slice(0, -1), this.id === null ? question.content : null, think)
  }

  async #ask(before: (UserMessage | Reply)[], text: string | null, think: boolean) {
    const reply = new Reply(() => this.onDraw(this))
    this.messages = [...before, reply]
    try {
      await bridge().sendMessage({ chatId: this.id, text, think }, (event) => {
        if (event.type === 'started') {
          this.id = event.chatId
          const question = before.at(-1)
          if (question?.role === 'user') question.memories = event.memories
          this.onSaved()
        }
        reply.handle(event)
      })
    } catch {
      reply.handle({ type: 'error', message: 'Something went wrong while sending that message.' })
    }
  }

  stop() {
    if (this.busy) void bridge().stopGeneration()
  }
}
