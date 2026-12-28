import { bridge, type ChatEvent, type ChatMessage } from './api'
import { MarkdownStream } from './markdown'

export class UserMessage {
  readonly role = 'user'
  constructor(readonly content: string) {}
}

export class Reply {
  readonly role = 'assistant'
  content = ''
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

  handle(event: ChatEvent) {
    if (!this.active) return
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
      this.content += this.#newText
      this.#markdown.push(this.#newText)
      this.#newText = ''
      this.blocks = this.#markdown.blocks
    }
    this.onDraw()
  }

  #end(event: Extract<ChatEvent, { type: 'done' | 'error' }>) {
    cancelAnimationFrame(this.#frame)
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

export class Chat {
  messages = $state.raw<(UserMessage | Reply)[]>([])
  busy = $derived.by(() => {
    const last = this.messages.at(-1)
    return last?.role === 'assistant' && last.active
  })

  constructor(private onDraw: () => void) {}

  async send(text: string, think: boolean) {
    // Skip failed exchanges that have no answer: some models reject two user turns in a row.
    const history: ChatMessage[] = []
    for (const m of this.messages) {
      if (m.role === 'assistant' && !m.content) history.pop()
      else history.push({ role: m.role, content: m.content })
    }
    history.push({ role: 'user', content: text })

    const reply = new Reply(this.onDraw)
    this.messages = [...this.messages, new UserMessage(text), reply]
    try {
      await bridge().sendMessage(history, think, (e) => reply.handle(e))
    } catch (e) {
      reply.handle({ type: 'error', message: String(e) })
    }
  }

  /** Asks the last question again in place of the reply that failed. */
  retry(think: boolean) {
    const [question, reply] = this.messages.slice(-2)
    if (question?.role !== 'user' || reply?.role !== 'assistant' || reply.active) return
    this.messages = this.messages.slice(0, -2)
    return this.send(question.content, think)
  }

  stop() {
    if (this.busy) void bridge().stopGeneration()
  }

  clear() {
    this.stop()
    this.messages = []
  }
}
