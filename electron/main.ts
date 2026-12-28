import { join } from 'node:path'
import { app, dialog, ipcMain, Menu, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { streamReply } from './chat'
import { Engine } from './engine'
import type { ChatEvent, ChatMessage } from './types'
import { createWindow, isOwnPage, lockDownBrowser } from './window'

app.setName('LazyAI')
lockDownBrowser()

let window: BrowserWindow | null = null
/** Cancels the reply in progress. Replaced each time a new one starts. */
let generation = new AbortController()

const engine = new Engine(join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'engine'), (status) =>
  window?.webContents.send('engine-status', status),
)

/** Like ipcMain.handle, but only answers our own page. */
function handle(channel: string, action: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame || !isOwnPage(event.senderFrame.url)) throw new Error('Refused')
    return action(event, ...args)
  })
}

function isMessages(value: unknown): value is ChatMessage[] {
  return (
    Array.isArray(value) &&
    value.every((m) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string')
  )
}

// The file dialog runs here, so the interface can never ask for an arbitrary path.
handle('pick-model', async () => {
  if (!window) return
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: 'Choose a model',
    filters: [{ name: 'GGUF models', extensions: ['gguf'] }],
    properties: ['openFile', 'dontAddToRecent'],
  })
  if (!filePaths[0]) return
  generation.abort()
  await engine.load(filePaths[0])
})

handle('engine-status', () => engine.status)

handle('send-message', async ({ sender }, id: unknown, messages: unknown, think: unknown) => {
  if (typeof id !== 'number' || !isMessages(messages)) throw new Error('Bad request')
  generation.abort()
  const { signal } = (generation = new AbortController())
  const emit = (event: ChatEvent) => {
    if (!sender.isDestroyed()) sender.send('chat-event', id, event)
  }
  const endpoint = engine.endpoint
  if (!endpoint) return emit({ type: 'error', message: 'The model isn’t ready yet.' })
  await streamReply(endpoint, messages.map(({ role, content }) => ({ role, content })), think === true, signal, emit)
})

handle('stop-generation', () => generation.abort())

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })

  const open = () => {
    window = createWindow(join(__dirname, '..', 'ui'), join(__dirname, 'preload.cjs'))
    window.on('closed', () => {
      window = null
      generation.abort()
    })
  }

  void app.whenReady().then(() => {
    // Mac needs a menu for the standard shortcuts to work; elsewhere it's clutter.
    Menu.setApplicationMenu(
      process.platform === 'darwin'
        ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
        : null,
    )
    open()
    app.on('activate', () => window ?? open())
    // Development shortcut so tests can skip the file dialog.
    if (!app.isPackaged && process.env.LAZYAI_MODEL) void engine.load(process.env.LAZYAI_MODEL)
  })

  app.on('window-all-closed', () => app.quit())

  let stopped = false
  app.on('will-quit', (e) => {
    if (stopped) return
    e.preventDefault()
    void engine.shutdown().finally(() => {
      stopped = true
      app.quit()
    })
  })
}
