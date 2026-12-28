// The app window, with every route to the network or to other pages closed.
import { readFile } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'
import { app, BrowserWindow, Menu, nativeTheme, protocol, session } from 'electron'

export const ORIGIN = 'app://lazyai'

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "img-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
}

/** Must run before the app is ready. */
export function lockDownBrowser() {
  protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true } }])
  // The interface is served from inside the app, so Chromium never needs a network. This proxy
  // address is deliberately dead: anything it tries to send goes nowhere.
  app.commandLine.appendSwitch('proxy-server', 'http://127.0.0.1:9')
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('disable-component-update')
  app.commandLine.appendSwitch('disable-domain-reliability')
  app.commandLine.appendSwitch('no-pings')
  app.enableSandbox()

  app.on('web-contents-created', (_, contents) => {
    contents.on('will-frame-navigate', (e) => {
      if (!isOwnPage(e.url)) e.preventDefault()
    })
    contents.on('will-attach-webview', (e) => e.preventDefault())
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  })
}

export function isOwnPage(url: string): boolean {
  return url.startsWith(`${ORIGIN}/`)
}

/** Maps a page address to a file inside `root`, or null if it points anywhere else. */
export function resolveAsset(root: string, url: string): string | null {
  if (!isOwnPage(url)) return null
  let path: string
  try {
    path = decodeURIComponent(new URL(url).pathname)
  } catch {
    return null
  }
  // A backslash separates folders only on Windows, and no file of ours has one.
  if (path.includes('\\')) return null
  const file = normalize(join(root, path === '/' ? 'index.html' : path))
  return file.startsWith(root + sep) && extname(file) in TYPES ? file : null
}

export function createWindow(root: string, preload: string): BrowserWindow {
  // With no "persist:" prefix this session lives in memory, so browsing data never reaches the disk.
  const ses = session.fromPartition('lazyai')
  if (!ses.protocol.isProtocolHandled('app')) {
    ses.protocol.handle('app', async ({ url }) => {
      const file = resolveAsset(root, url)
      const data = file && (await readFile(file).catch(() => null))
      if (!data) return new Response(null, { status: 404 })
      return new Response(new Uint8Array(data), {
        headers: {
          'content-type': TYPES[extname(file)],
          'content-security-policy': CSP,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
        },
      })
    })
    ses.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !/^(app|devtools):/.test(url) }))
    // The Copy button is the only thing that needs a permission.
    ses.setPermissionRequestHandler((_, permission, done) => done(permission === 'clipboard-sanitized-write'))
    ses.setPermissionCheckHandler((_, permission) => permission === 'clipboard-sanitized-write')
  }
  // Otherwise Electron can download spelling dictionaries from Google.
  ses.setSpellCheckerEnabled(false)

  const window = new BrowserWindow({
    title: 'LazyAI',
    icon: join(__dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    width: 1000,
    height: 760,
    minWidth: 480,
    minHeight: 420,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1b1a19' : '#faf9f7',
    webPreferences: {
      session: ses,
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })
  window.once('ready-to-show', () => window.show())
  window.webContents.on('context-menu', (_, { isEditable, selectionText }) => {
    if (isEditable) Menu.buildFromTemplate([{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }]).popup({ window })
    else if (selectionText.trim()) Menu.buildFromTemplate([{ role: 'copy' }]).popup({ window })
  })
  void window.loadURL(`${ORIGIN}/`)
  return window
}
