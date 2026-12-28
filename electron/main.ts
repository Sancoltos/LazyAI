import { join } from 'node:path'
import { app, dialog, ipcMain, Menu, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { CATALOG, pageFor } from './catalog'
import { streamReply } from './chat'
import { Engine } from './engine'
import { checkModelFile } from './gguf'
import { detectHardware } from './hardware'
import { Library } from './library'
import { suggest } from './suggest'
import type { ChatEvent, ChatMessage } from './types'
import { createWindow, isOwnPage, lockDownBrowser } from './window'

app.setName('LazyAI')
// Lets tests run beside a real copy without touching its settings.
if (!app.isPackaged && process.env.LAZYAI_DATA) app.setPath('userData', process.env.LAZYAI_DATA)
lockDownBrowser()

let window: BrowserWindow | null = null
/** Cancels the reply in progress. Replaced each time a new one starts. */
let generation = new AbortController()

const engineDir = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'engine')
let gpu: Promise<number> | undefined
const gpuMiB = () => (gpu ??= detectHardware(engineDir).then((h) => (h.gpu && !h.gpu.sharesRam ? h.gpu.memoryMiB : 0)))
const engine = new Engine(engineDir, (status) => window?.webContents.send('engine-status', status), gpuMiB)
const library = new Library(join(app.getPath('userData'), 'models.json'))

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

function load(path: string) {
  generation.abort()
  return engine.load(path)
}

function useModel(path: string) {
  library.use(path)
  return load(path)
}

// The file dialog runs here, so the interface can never ask for an arbitrary path.
handle('add-model', async () => {
  if (!window) return { added: false }
  const { filePaths } = await dialog.showOpenDialog(window, {
    title: 'Choose a model',
    defaultPath: app.getPath('downloads'),
    filters: [{ name: 'GGUF models', extensions: ['gguf'] }],
    properties: ['openFile', 'dontAddToRecent'],
  })
  if (!filePaths[0]) return { added: false }
  // Checked before it's remembered, so a wrong file never joins the list.
  const problem = await checkModelFile(filePaths[0], await gpuMiB())
  if (problem) return { added: false, problem }
  await useModel(filePaths[0])
  return { added: true }
})

handle('linked-models', () => library.list())

handle('use-model', async (_, id: unknown) => {
  const path = library.find(id)
  if (path) await useModel(path)
})

handle('forget-model', async (_, id: unknown) => {
  const path = library.find(id)
  if (!path) return
  const inUse = path === library.current
  library.forget(path)
  if (inUse) {
    generation.abort()
    await engine.shutdown()
  }
})

handle('reload-model', async () => {
  if (library.current) await load(library.current)
})

// Looked up afresh each time the list is shown, since disk space changes.
handle('suggestions', async () => suggest(await detectHardware(engineDir)))

// The only thing in the app that leads outside, and only ever to a page from our own list.
handle('open-model-page', async (_, id: unknown) => {
  const model = CATALOG.find((m) => m.id === id)
  if (model) await shell.openExternal(pageFor(model))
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
    // Development shortcut so tests can skip the file dialog.
    if (!app.isPackaged && process.env.LAZYAI_MODEL) library.use(process.env.LAZYAI_MODEL)
    if (library.current) void load(library.current)
    open()
    app.on('activate', () => window ?? open())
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
