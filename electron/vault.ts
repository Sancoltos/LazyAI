// Opens the encrypted database with a key that only this user's system account can unlock.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { NewerVersionError, Store } from './store'
import type { StorageStatus } from './types'

/** Encrypts small secrets with the system's own key storage: DPAPI, the Mac Keychain or a Linux keyring. */
export type KeyStorage = {
  available(): Promise<boolean>
  protect(text: string): Promise<Buffer>
  unprotect(data: Buffer): Promise<string>
  /** Resolves once whatever `unprotect` depends on is safely on disk. */
  settled(): Promise<void>
}

type Opened = { store: Store; status: StorageStatus }

const DATABASE = 'lazyai.db'
const KEY = 'lazyai.key'
/** A brand new key, until the system's protection for it has been saved too. */
const NEW_KEY = 'lazyai.key.new'

/**
 * Never throws and never deletes anything. If chats can't be stored safely, the app still works, but
 * with a database in memory that disappears when it closes.
 */
export async function openVault(dir: string, keys: KeyStorage): Promise<Opened> {
  const database = join(dir, DATABASE)
  const keyFile = join(dir, KEY)
  const newKeyFile = join(dir, NEW_KEY)
  const temporary = (problem: string, canReset: boolean): Opened => ({
    store: new Store(':memory:', randomBytes(32).toString('hex')),
    status: { problem, canReset },
  })

  try {
    if (!(await keys.available()))
      return temporary('This system has no secure place to keep a key, so chats won’t be saved when you close LazyAI.', false)
    mkdirSync(dir, { recursive: true })

    if (!existsSync(keyFile) && existsSync(newKeyFile)) {
      // The app closed within seconds of its first launch. If it closed normally the key works. If it
      // crashed the key may be useless, but there was only a moment's use to lose, so start again.
      const store = await tryNewKey(database, newKeyFile, keys)
      if (store) {
        void confirmKey(dir, keys)
        return { store, status: { problem: null, canReset: false } }
      }
      setAside(dir)
    }

    let key: string
    if (existsSync(keyFile)) {
      key = await keys.unprotect(readFileSync(keyFile))
    } else if (existsSync(database)) {
      return temporary('Your saved chats can’t be opened because their key is missing. New chats won’t be saved.', true)
    } else {
      key = randomBytes(32).toString('hex')
      await writeDurably(newKeyFile, await keys.protect(key))
      void confirmKey(dir, keys)
    }
    return { store: new Store(database, key), status: { problem: null, canReset: false } }
  } catch (e) {
    console.error('Could not open saved chats:', e instanceof Error ? e.message : e)
    if (e instanceof NewerVersionError)
      return temporary('Your saved chats were made by a newer version of LazyAI. Update the app to open them. New chats won’t be saved.', false)
    return temporary('Your saved chats can’t be unlocked. They may belong to another system account, or be damaged. New chats won’t be saved.', true)
  }
}

async function tryNewKey(database: string, newKeyFile: string, keys: KeyStorage): Promise<Store | null> {
  try {
    return new Store(database, await keys.unprotect(readFileSync(newKeyFile)))
  } catch {
    return null
  }
}

/** From here on the key is treated as the only way into the user's chats. */
async function confirmKey(dir: string, keys: KeyStorage) {
  try {
    await keys.settled()
    renameSync(join(dir, NEW_KEY), join(dir, KEY))
  } catch (e) {
    // It stays provisional, and the next launch tries again.
    console.error('Could not confirm the key:', e instanceof Error ? e.message : e)
  }
}

/** Puts chats that can't be opened to one side, so that a fresh start is possible. */
export function setAside(dir: string) {
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  for (const name of [DATABASE, `${DATABASE}-wal`, `${DATABASE}-shm`, KEY, NEW_KEY]) {
    const file = join(dir, name)
    if (existsSync(file)) renameSync(file, join(dir, `locked-${stamp}-${name}`))
  }
}

/** Losing the key would lose every chat, so make sure it has reached the disk before using it. */
async function writeDurably(path: string, data: Buffer) {
  const temporary = `${path}.tmp`
  rmSync(temporary, { force: true })
  const file = await open(temporary, 'wx', 0o600)
  try {
    await file.writeFile(data)
    await file.sync()
  } finally {
    await file.close()
  }
  renameSync(temporary, path)
}
