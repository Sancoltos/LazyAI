// Shared by the main process, the preload bridge and the interface.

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

/** Everything the interface is able to do. Exposed as `window.lazyai`. */
export type Bridge = {
  pickModel(): Promise<void>
  engineStatus(): Promise<EngineStatus>
  onEngineStatus(listener: (status: EngineStatus) => void): void
  sendMessage(messages: ChatMessage[], think: boolean, onEvent: (event: ChatEvent) => void): Promise<void>
  stopGeneration(): Promise<void>
}
