// Shared by the main process, the preload bridge and the interface.

export type EngineStatus =
  | { state: 'none' }
  | { state: 'loading'; model: string; recovering?: boolean }
  | { state: 'ready'; model: string }
  | { state: 'failed'; model: string; message: string }

export type FinishReason = 'finished' | 'stopped' | 'length'

export type ChatEvent =
  /** Always first. Tells a new chat what its id is. */
  | { type: 'started'; chatId: number }
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'done'; reason: FinishReason; tokensPerSecond: number | null }
  | { type: 'error'; message: string }

export type ChatMessage = { role: 'user' | 'assistant'; content: string }

export type SavedMessage = ChatMessage & {
  thinking: string
  error: string
  reason: FinishReason | null
  /** Tokens per second. */
  speed: number | null
}

export type ChatSummary = { id: number; title: string; updated: number }

/** `chatId` is null for a new chat. `text` is null to answer the last question again. */
export type SendRequest = { chatId: number | null; text: string | null; think: boolean }

/** `problem` says why chats aren't being saved, or is null when they are. */
export type StorageStatus = { problem: string | null; canReset: boolean }

export type Hardware = {
  cpu: string
  ramMiB: number
  /** The graphics card the engine will use, or null if there's none worth using. */
  gpu: { name: string; memoryMiB: number; sharesRam: boolean } | null
  /** Free space on the drive that holds the user's home folder, or null if unknown. */
  diskFreeMiB: number | null
}

export type Suggestion = {
  kind: 'best' | 'smaller' | 'larger'
  id: string
  name: string
  file: string
  quantization: string
  licence: string
  downloadBytes: number
  memoryMiB: number
  reason: string
}

/** A model file the user has linked. The interface sees an id, never the path. */
export type LinkedModel = { id: string; name: string; bytes: number | null; current: boolean }

export type Suggestions = { hardware: Hardware; list: Suggestion[]; note: string | null }

/** Everything the interface is able to do. Exposed as `window.lazyai`. */
export type Bridge = {
  engineStatus(): Promise<EngineStatus>
  onEngineStatus(listener: (status: EngineStatus) => void): void
  linkedModels(): Promise<LinkedModel[]>
  /** Opens the file picker, then links and loads the file. `added` is false if the user backed out. */
  addModel(): Promise<{ added: boolean; problem?: string }>
  useModel(id: string): Promise<void>
  /** Unlinks a model. The file itself is left alone. */
  forgetModel(id: string): Promise<void>
  /** Loads the current model again after a failure. */
  reloadModel(): Promise<void>
  suggestions(): Promise<Suggestions>
  /** Opens a suggested model's page on Hugging Face in the user's browser. */
  openModelPage(id: string): Promise<void>
  storageStatus(): Promise<StorageStatus>
  /** Puts chats that can't be opened to one side and restarts with an empty list. */
  resetStorage(): Promise<void>
  chats(): Promise<ChatSummary[]>
  openChat(id: number): Promise<SavedMessage[]>
  renameChat(id: number, title: string): Promise<void>
  deleteChat(id: number): Promise<void>
  deleteAllChats(): Promise<void>
  sendMessage(request: SendRequest, onEvent: (event: ChatEvent) => void): Promise<void>
  stopGeneration(): Promise<void>
}
