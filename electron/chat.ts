// Streams one reply from the engine.
import { call, readAll, type Endpoint } from './http'
import type { ChatEvent, ChatMessage } from './types'

const SYSTEM_PROMPT = 'You are a helpful, friendly assistant. Answer clearly and concisely.'
const LOST = 'The engine stopped before it could finish this reply.'

/** Always ends by emitting exactly one `done` or `error`. */
export async function streamReply(
  endpoint: Endpoint,
  messages: ChatMessage[],
  think: boolean,
  signal: AbortSignal,
  emit: (event: ChatEvent) => void,
): Promise<void> {
  let last: ChatEvent
  try {
    const body = { messages: [{ role: 'system', content: SYSTEM_PROMPT }, ...messages], ...(!think && { reasoning_effort: 'none' }) }
    last = await stream(endpoint, body, signal, emit)
  } catch {
    last = { type: 'error', message: LOST }
  }
  emit(signal.aborted ? { type: 'done', reason: 'stopped', tokensPerSecond: null } : last)
}

/** Sends a chat request, emitting text as it comes. Resolves to how it ended; throws if the engine stops. */
export async function stream(endpoint: Endpoint, body: object, signal: AbortSignal, emit: (event: ChatEvent) => void): Promise<ChatEvent> {
  // Aborting closes the connection, which makes the server stop generating.
  const res = await call(endpoint, 'POST', '/v1/chat/completions', { body: { ...body, stream: true }, signal })
  if (res.statusCode !== 200) return explain(parse(await readAll(res))?.error)

  // Decodes as a stream, so a character cut in half between two chunks is never garbled.
  res.setEncoding('utf8')
  let rest = ''
  let reason: 'finished' | 'length' = 'finished'
  let tokensPerSecond: number | null = null
  for await (const chunk of res) {
    const lines = (rest + chunk).split('\n')
    rest = lines.pop()!
    for (const line of lines) {
      if (signal.aborted) break
      const colon = line.indexOf(':')
      const data = line.slice(colon + 1).trim()
      if (colon < 0 || !data) continue
      if (data === '[DONE]') return { type: 'done', reason, tokensPerSecond }
      const value = parse(data)
      if (!value) continue
      if (line.startsWith('error')) return explain(value)
      if (value.error) return explain(value.error)
      const choice = value.choices?.[0]
      if (choice?.delta?.reasoning_content) emit({ type: 'thinking', text: choice.delta.reasoning_content })
      if (choice?.delta?.content) emit({ type: 'text', text: choice.delta.content })
      if (choice?.finish_reason) reason = choice.finish_reason === 'length' ? 'length' : 'finished'
      tokensPerSecond = value.timings?.predicted_per_second ?? tokensPerSecond
    }
  }
  return { type: 'error', message: LOST }
}

function parse(text: string): any {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function explain(error: { type?: string; message?: string } | undefined): ChatEvent {
  if (error?.type === 'exceed_context_size_error')
    return { type: 'error', message: 'This conversation is too long for the model. Start a new chat to carry on.' }
  if (error?.message) return { type: 'error', message: `The engine reported a problem: ${error.message}` }
  return { type: 'error', message: 'The engine couldn’t answer that message.' }
}
