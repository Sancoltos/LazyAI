import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { app, dialog, ipcMain, Menu, safeStorage, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { CATALOG, pageFor } from './catalog'
import { Conversations } from './conversations'
import { Engine } from './engine'
import { checkModelFile } from './gguf'
import { detectHardware } from './hardware'
import { Library } from './library'
import { Memory } from './memory'
import type { Store } from './store'
import { suggest } from './suggest'
import type { ChatEvent, SendRequest, StorageStatus } from './types'
import { openVault, setAside, type KeyStorage } from './vault'
import { createWindow, isOwnPage, lockDownBrowser } from './window'

app.setName('LazyAI')
// Gives LazyAI its own place on the Windows taskbar rather than sharing Electron's.
app.setAppUserModelId('app.lazyai.desktop')
// Lets tests run beside a real copy without touching its settings.
if (!app.isPackaged && process.env.LAZYAI_DATA) app.setPath('userData', process.env.LAZYAI_DATA)
lockDownBrowser()

const engineDir = join(app.isPackaged ? process.resourcesPath : app.getAppPath(), 'engine')
const dataDir = app.getPath('userData')
let window: BrowserWindow | null = null
let gpu: Promise<number> | undefined
const gpuMiB = () => (gpu ??= detectHardware(engineDir).then((h) => (h.gpu && !h.gpu.sharesRam ? h.gpu.memoryMiB : 0)))
const engine = new Engine(
  engineDir,
  (status) => {
    window?.webContents.send('engine-status', status)
    if (status.state === 'ready') memory.wake()
  },
  gpuMiB,
)

// Set once the database is open, which happens before the window exists.
let store: Store
let storage: StorageStatus
let library: Library
let memory: Memory
let conversations: Conversations

const keys: KeyStorage = {
  // On Linux without a keyring, Electron would "protect" the key with a password that anyone can look up.
  available: async () =>
    (await safeStorage.isAsyncEncryptionAvailable()) &&
    (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  protect: (text) => safeStorage.encryptStringAsync(text),
  unprotect: async (data) => (await safeStorage.decryptStringAsync(data)).result,
  // On Windows the protection lives in Chromium's "Local State" file, first written about 10 seconds
  // after launch. Mac and Linux keep it in the system's own store straight away.
  settled: async () => {
    if (process.platform !== 'win32') return
    for (;;) {
      const state = await readFile(join(dataDir, 'Local State'), 'utf8').catch(() => '')
      if (state.includes('"encrypted_key"')) return
      await sleep(500, undefined, { ref: false })
    }
  },
}

async function openStorage() {
  ;({ store, status: storage } = await openVault(dataDir, keys))
  library = new Library(store)
  library.importOld(join(dataDir, 'models.json'))
  const endpoint = () => engine.endpoint
  memory = new Memory(store, endpoint, (learned) => window?.webContents.send('learned', learned))
  conversations = new Conversations(store, endpoint, memory)
}

/** Like ipcMain.handle, but only answers our own page. */
function handle(channel: string, action: (event: IpcMainInvokeEvent, ...args: any[]) => unknown) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!event.senderFrame || !isOwnPage(event.senderFrame.url)) throw new Error('Refused')
    return action(event, ...args)
  })
}

async function load(path: string) {
  await conversations.stop()
  await engine.load(path)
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
    await conversations.stop()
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

handle('storage-status', () => storage)

handle('reset-storage', async () => {
  if (!storage.canReset) return
  await conversations.stop()
  memory.pause()
  const models = store.models()
  store.close()
  setAside(dataDir)
  await openStorage()
  for (const { path } of models.sort((a, b) => Number(a.current) - Number(b.current))) library.use(path)
})

const isId = (value: unknown): value is number => Number.isSafeInteger(value)

handle('chats', () => store.chats())

handle('open-chat', (_, id: unknown) => (isId(id) ? conversations.open(id) : []))

handle('rename-chat', (_, id: unknown, title: unknown) => {
  if (isId(id) && typeof title === 'string' && title.trim()) store.renameChat(id, title.trim().slice(0, 200))
})

handle('delete-chat', async (_, id: unknown) => {
  if (!isId(id)) return
  await conversations.stop(id)
  memory.interrupt()
  store.deleteChat(id)
})

handle('delete-all-chats', async () => {
  await conversations.stop()
  memory.interrupt()
  store.deleteAllChats()
})

const fact = (value: unknown) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 300) : '')

handle('memory', () => ({ enabled: memory.enabled, list: store.memories().reverse().map(({ id, text }) => ({ id, text })) }))

handle('set-memory-enabled', (_, on: unknown) => void (memory.enabled = on === true))

handle('add-memory', (_, text: unknown) => {
  if (fact(text)) memory.add(fact(text))
})

handle('edit-memory', (_, id: unknown, text: unknown) => {
  if (isId(id) && fact(text)) memory.edit(id, fact(text))
})

handle('delete-memory', (_, id: unknown) => {
  if (isId(id)) memory.delete(id)
})

handle('delete-all-memories', () => memory.deleteAll())

handle('send-message', async ({ sender }, id: unknown, request: SendRequest) => {
  const { chatId, text, think } = request
  if (!isId(id) || !(chatId === null || isId(chatId)) || !(text === null || (typeof text === 'string' && text.trim())))
    throw new Error('Bad request')
  await conversations.send({ chatId, text, think: think === true }, (event: ChatEvent) => {
    if (!sender.isDestroyed()) sender.send('chat-event', id, event)
  })
})

handle('stop-generation', () => conversations.stop())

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
      void conversations.stop()
    })
  }

  void app.whenReady().then(async () => {
    // Mac needs a menu for the standard shortcuts to work; elsewhere it's clutter.
    Menu.setApplicationMenu(
      process.platform === 'darwin'
        ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
        : null,
    )
    await openStorage()
    // Development shortcut so tests can skip the file dialog.
    if (!app.isPackaged && process.env.LAZYAI_MODEL) library.use(process.env.LAZYAI_MODEL)
    if (library.current) void load(library.current)
    open()
    app.on('activate', () => window ?? open())
  })

  app.on('window-all-closed', () => app.quit())

  let finished = false
  app.on('will-quit', (e) => {
    if (finished || !store) return
    e.preventDefault()
    void conversations
      .stop()
      .then(() => engine.shutdown())
      .finally(() => {
        memory.pause()
        store.close()
        finished = true
        app.quit()
      })
  })
}
