// The only bridge between the interface and the rest of the app.
import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge, ChatEvent } from './types'

let nextId = 0
const listeners = new Map<number, (event: ChatEvent) => void>()
ipcRenderer.on('chat-event', (_, id: number, event: ChatEvent) => {
  listeners.get(id)?.(event)
  if (event.type === 'done' || event.type === 'error') listeners.delete(id)
})

const bridge: Bridge = {
  engineStatus: () => ipcRenderer.invoke('engine-status'),
  onEngineStatus: (listener) => void ipcRenderer.on('engine-status', (_, status) => listener(status)),
  linkedModels: () => ipcRenderer.invoke('linked-models'),
  addModel: () => ipcRenderer.invoke('add-model'),
  useModel: (id) => ipcRenderer.invoke('use-model', id),
  forgetModel: (id) => ipcRenderer.invoke('forget-model', id),
  reloadModel: () => ipcRenderer.invoke('reload-model'),
  suggestions: () => ipcRenderer.invoke('suggestions'),
  openModelPage: (id) => ipcRenderer.invoke('open-model-page', id),
  storageStatus: () => ipcRenderer.invoke('storage-status'),
  resetStorage: () => ipcRenderer.invoke('reset-storage'),
  chats: () => ipcRenderer.invoke('chats'),
  openChat: (id) => ipcRenderer.invoke('open-chat', id),
  renameChat: (id, title) => ipcRenderer.invoke('rename-chat', id, title),
  deleteChat: (id) => ipcRenderer.invoke('delete-chat', id),
  deleteAllChats: () => ipcRenderer.invoke('delete-all-chats'),
  memory: () => ipcRenderer.invoke('memory'),
  onLearned: (listener) => void ipcRenderer.on('learned', (_, learned) => listener(learned)),
  setMemoryEnabled: (on) => ipcRenderer.invoke('set-memory-enabled', on),
  addMemory: (text) => ipcRenderer.invoke('add-memory', text),
  editMemory: (id, text) => ipcRenderer.invoke('edit-memory', id, text),
  deleteMemory: (id) => ipcRenderer.invoke('delete-memory', id),
  deleteAllMemories: () => ipcRenderer.invoke('delete-all-memories'),
  sendMessage: (request, onEvent) => {
    const id = ++nextId
    listeners.set(id, onEvent)
    return ipcRenderer.invoke('send-message', id, request)
  },
  stopGeneration: () => ipcRenderer.invoke('stop-generation'),
}
contextBridge.exposeInMainWorld('lazyai', bridge)
