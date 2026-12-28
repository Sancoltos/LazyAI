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
  pickModel: () => ipcRenderer.invoke('pick-model'),
  engineStatus: () => ipcRenderer.invoke('engine-status'),
  onEngineStatus: (listener) => void ipcRenderer.on('engine-status', (_, status) => listener(status)),
  sendMessage: (messages, think, onEvent) => {
    const id = ++nextId
    listeners.set(id, onEvent)
    return ipcRenderer.invoke('send-message', id, messages, think)
  },
  stopGeneration: () => ipcRenderer.invoke('stop-generation'),
}
contextBridge.exposeInMainWorld('lazyai', bridge)
