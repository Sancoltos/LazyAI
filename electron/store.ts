// The encrypted database: chats, messages and linked models.
import Database from 'better-sqlite3-multiple-ciphers'
import type { ChatSummary, FinishReason, SavedMessage } from './types'

/** Each entry upgrades the database by one version. Never edit one that has been released: add another. */
const MIGRATIONS = [
  `CREATE TABLE chats (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL,
     updated INTEGER NOT NULL
   );
   CREATE INDEX chats_by_date ON chats (updated DESC);
   CREATE TABLE messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     chat INTEGER NOT NULL REFERENCES chats (id) ON DELETE CASCADE,
     role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
     content TEXT NOT NULL,
     thinking TEXT NOT NULL DEFAULT '',
     error TEXT NOT NULL DEFAULT '',
     reason TEXT,
     speed REAL
   );
   CREATE INDEX messages_by_chat ON messages (chat, id);
   CREATE TABLE models (path TEXT PRIMARY KEY, current INTEGER NOT NULL DEFAULT 0);`,
]

export type ReplyResult = {
  content: string
  thinking: string
  error?: string
  reason?: FinishReason | null
  speed?: number | null
}

export class Store {
  #db: Database.Database

  /** `file` may be ':memory:', which is never written to disk. `key` is 32 bytes as hex. */
  constructor(file: string, key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('Bad key')
    const db = new Database(file)
    try {
      // SQLCipher 4 format. The key is random already, so it's used as it is ("x'...'") rather than
      // being stretched like a password.
      if (file !== ':memory:') {
        db.pragma(`cipher = 'sqlcipher'`)
        db.pragma('legacy = 4')
        db.pragma(`key = "x'${key}'"`)
      }
      // The first read, which fails if the key is wrong or the file is damaged.
      const version = db.pragma('user_version', { simple: true }) as number
      if (version > MIGRATIONS.length) throw new NewerVersionError()
      db.pragma('journal_mode = WAL')
      db.pragma('foreign_keys = ON')
      // Deleted text is overwritten rather than left behind, and nothing spills into temporary files.
      db.pragma('secure_delete = ON')
      db.pragma('temp_store = MEMORY')
      for (let v = version; v < MIGRATIONS.length; v++) {
        db.transaction(() => {
          db.exec(MIGRATIONS[v])
          db.pragma(`user_version = ${v + 1}`)
        })()
      }
    } catch (e) {
      db.close()
      throw e
    }
    this.#db = db
  }

  close() {
    this.#db.close()
  }

  chats(): ChatSummary[] {
    return this.#db.prepare('SELECT id, title, updated FROM chats ORDER BY updated DESC, id DESC').all() as ChatSummary[]
  }

  createChat(title: string): number {
    return Number(this.#db.prepare('INSERT INTO chats (title, updated) VALUES (?, ?)').run(title, Date.now()).lastInsertRowid)
  }

  hasChat(id: number): boolean {
    return !!this.#db.prepare('SELECT 1 FROM chats WHERE id = ?').get(id)
  }

  renameChat(id: number, title: string) {
    this.#db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, id)
  }

  deleteChat(id: number) {
    this.#db.prepare('DELETE FROM chats WHERE id = ?').run(id)
    this.#scrub()
  }

  deleteAllChats() {
    this.#db.exec('DELETE FROM chats')
    this.#scrub()
  }

  /** Clears recent changes out of the journal file, so deleted text doesn't linger there. */
  #scrub() {
    this.#db.pragma('wal_checkpoint(TRUNCATE)')
  }

  messages(chat: number): (SavedMessage & { id: number })[] {
    return this.#db
      .prepare('SELECT id, role, content, thinking, error, reason, speed FROM messages WHERE chat = ? ORDER BY id')
      .all(chat) as (SavedMessage & { id: number })[]
  }

  /** Adds a question and an empty reply to fill in. Returns the reply's id. */
  addExchange(chat: number, question: string): number {
    return this.#db.transaction(() => {
      this.#db.prepare(`INSERT INTO messages (chat, role, content) VALUES (?, 'user', ?)`).run(chat, question)
      return this.addReply(chat)
    })()
  }

  addReply(chat: number): number {
    this.#db.prepare('UPDATE chats SET updated = ? WHERE id = ?').run(Date.now(), chat)
    // Counts as stopped until it finishes, which is right if the app dies half way.
    const added = this.#db.prepare(`INSERT INTO messages (chat, role, content, reason) VALUES (?, 'assistant', '', 'stopped')`).run(chat)
    return Number(added.lastInsertRowid)
  }

  updateReply(id: number, { content, thinking, error = '', reason = 'stopped', speed = null }: ReplyResult) {
    this.#db
      .prepare('UPDATE messages SET content = ?, thinking = ?, error = ?, reason = ?, speed = ? WHERE id = ?')
      .run(content, thinking, error, reason, speed, id)
  }

  deleteMessage(id: number) {
    this.#db.prepare('DELETE FROM messages WHERE id = ?').run(id)
  }

  models(): { path: string; current: boolean }[] {
    const rows = this.#db.prepare('SELECT path, current FROM models ORDER BY rowid').all() as { path: string; current: number }[]
    return rows.map(({ path, current }) => ({ path, current: current === 1 }))
  }

  /** Links a model file if it's new, and makes it the current one. */
  useModel(path: string) {
    this.#db.transaction(() => {
      this.#db.exec('UPDATE models SET current = 0')
      this.#db.prepare('INSERT INTO models (path, current) VALUES (?, 1) ON CONFLICT (path) DO UPDATE SET current = 1').run(path)
    })()
  }

  forgetModel(path: string) {
    this.#db.prepare('DELETE FROM models WHERE path = ?').run(path)
  }
}

export class NewerVersionError extends Error {}
