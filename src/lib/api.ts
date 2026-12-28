import { Channel, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

export type EngineStatus =
  | { state: 'none' }
  | { state: 'loading' | 'ready'; model: string }
  | { state: 'failed'; model: string; message: string }

export type ChatEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'done'; reason: 'finished' | 'stopped' | 'length'; tokensPerSecond: number | null }
  | { type: 'error'; message: string }

export type ChatMessage = { role: 'user' | 'assistant'; content: string }

export const pickModel = () => invoke<void>('pick_model')
export const stopGeneration = () => invoke<void>('stop_generation')

export async function watchStatus(set: (s: EngineStatus) => void) {
  // Listen first, then ask, so a change in between isn't missed.
  let heard = false
  await listen<EngineStatus>('engine-status', (e) => {
    heard = true
    set(e.payload)
  })
  const now = await invoke<EngineStatus>('engine_status')
  if (!heard) set(now)
}

export function sendMessage(messages: ChatMessage[], think: boolean, onEvent: (e: ChatEvent) => void) {
  const channel = new Channel<ChatEvent>()
  channel.onmessage = onEvent
  return invoke<void>('send_message', { messages, think, onEvent: channel })
}
