// The encrypted database: chats, messages and linked models.
import Database from 'better-sqlite3-multiple-ciphers'
import type { ChatSummary, FinishReason, MemoryKind, SavedMessage } from './types'

/** Each entry upgrades the database by one version. Never edit one that has been released: add another. */
export const MIGRATIONS = [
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

  // Memory. `chat` is where a fact was learned. `topics` is null until the model has suggested some.
  // `pending` marks messages still to be read for facts; `recalled` lists the facts sent with one.
  `CREATE TABLE memories (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     text TEXT NOT NULL,
     kind TEXT NOT NULL DEFAULT 'other',
     topics TEXT,
     chat INTEGER REFERENCES chats (id) ON DELETE SET NULL,
     updated INTEGER NOT NULL
   );
   CREATE INDEX memories_by_chat ON memories (chat);
   CREATE VIRTUAL TABLE memory_index USING fts5 (
     text, topics, content = 'memories', content_rowid = 'id', tokenize = 'porter unicode61 remove_diacritics 2'
   );
   INSERT INTO memory_index (memory_index, rank) VALUES ('secure-delete', 1);
   CREATE TRIGGER memory_added AFTER INSERT ON memories BEGIN
     INSERT INTO memory_index (rowid, text, topics) VALUES (new.id, new.text, new.topics);
   END;
   CREATE TRIGGER memory_deleted AFTER DELETE ON memories BEGIN
     INSERT INTO memory_index (memory_index, rowid, text, topics) VALUES ('delete', old.id, old.text, old.topics);
   END;
   CREATE TRIGGER memory_changed AFTER UPDATE OF text, topics ON memories BEGIN
     INSERT INTO memory_index (memory_index, rowid, text, topics) VALUES ('delete', old.id, old.text, old.topics);
     INSERT INTO memory_index (rowid, text, topics) VALUES (new.id, new.text, new.topics);
   END;
   ALTER TABLE messages ADD COLUMN pending INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE messages ADD COLUMN recalled TEXT NOT NULL DEFAULT '[]';
   CREATE INDEX messages_pending ON messages (id) WHERE pending = 1;
   CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL);`,
]

export type StoredMessage = Omit<SavedMessage, 'memories'> & { id: number; recalled: number[] }
export type StoredMemory = { id: number; text: string; kind: MemoryKind; chat: number | null }
type NewMemory = { text: string; kind: MemoryKind; topics: string | null }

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

  messages(chat: number): StoredMessage[] {
    const rows = this.#db
      .prepare('SELECT id, role, content, thinking, error, reason, speed, recalled FROM messages WHERE chat = ? ORDER BY id')
      .all(chat) as (Omit<StoredMessage, 'recalled'> & { recalled: string })[]
    return rows.map((row) => ({ ...row, recalled: JSON.parse(row.recalled) }))
  }

  /** Adds a question and an empty reply to fill in. Returns the reply's id. */
  addExchange(chat: number, question: string, { recalled = [] as number[], pending = false } = {}): number {
    return this.#db.transaction(() => {
      this.#db
        .prepare(`INSERT INTO messages (chat, role, content, recalled, pending) VALUES (?, 'user', ?, ?, ?)`)
        .run(chat, question, JSON.stringify(recalled), pending ? 1 : 0)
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

  /** Takes the oldest message still to be read for facts. */
  takePendingMessage(): { id: number; chat: number; content: string } | undefined {
    return this.#db
      .prepare(
        `UPDATE messages SET pending = 0 WHERE id = (SELECT id FROM messages WHERE pending = 1 ORDER BY id LIMIT 1)
         RETURNING id, chat, content`,
      )
      .get() as { id: number; chat: number; content: string } | undefined
  }

  setPending(id: number) {
    this.#db.prepare('UPDATE messages SET pending = 1 WHERE id = ?').run(id)
  }

  clearPending() {
    this.#db.exec('UPDATE messages SET pending = 0 WHERE pending = 1')
  }

  /** Oldest first. */
  memories(): StoredMemory[] {
    return this.#db.prepare('SELECT id, text, kind, chat FROM memories ORDER BY updated, id').all() as StoredMemory[]
  }

  /** Facts that belong in every chat: the user's name and how they like replies. */
  standingMemories(): StoredMemory[] {
    return this.memories().filter((m) => m.kind !== 'other')
  }

  /** Facts that share a word with `terms`, best match first. */
  searchMemories(terms: string[]): StoredMemory[] {
    if (!terms.length) return []
    const query = terms.map((t) => `"${t.replaceAll('"', '')}"`).join(' OR ')
    return this.#db
      .prepare(
        `SELECT m.id, m.text, m.kind, m.chat FROM memory_index JOIN memories m ON m.id = memory_index.rowid
         WHERE memory_index MATCH ? ORDER BY bm25(memory_index, 2, 1) LIMIT 50`,
      )
      .all(query) as StoredMemory[]
  }

  addMemory({ text, kind, topics }: NewMemory, chat: number | null) {
    this.#db.prepare('INSERT INTO memories (text, kind, topics, chat, updated) VALUES (?, ?, ?, ?, ?)').run(text, kind, topics, chat, Date.now())
  }

  replaceMemory(id: number, { text, kind, topics }: NewMemory, chat: number | null) {
    this.#db
      .prepare('UPDATE memories SET text = ?, kind = ?, topics = ?, chat = ?, updated = ? WHERE id = ?')
      .run(text, kind, topics, chat, Date.now(), id)
    this.#scrub()
  }

  /** The kind stays until the model has looked at the new wording. */
  editMemory(id: number, text: string) {
    this.#db.prepare('UPDATE memories SET text = ?, topics = NULL, chat = NULL, updated = ? WHERE id = ?').run(text, Date.now(), id)
    this.#scrub()
  }

  deleteMemory(id: number) {
    this.#db.prepare('DELETE FROM memories WHERE id = ?').run(id)
    this.#scrub()
  }

  deleteAllMemories() {
    this.#db.exec('DELETE FROM memories')
    this.#scrub()
  }

  /** Takes a fact that has no topics yet. */
  takeUndescribedMemory(): { id: number; text: string; kind: MemoryKind } | undefined {
    return this.#db
      .prepare(`UPDATE memories SET topics = '' WHERE id = (SELECT id FROM memories WHERE topics IS NULL LIMIT 1) RETURNING id, text, kind`)
      .get() as { id: number; text: string; kind: MemoryKind } | undefined
  }

  /** Does nothing if the fact has been reworded since. */
  describeMemory(id: number, text: string, { kind, topics }: Omit<NewMemory, 'text'>) {
    this.#db.prepare('UPDATE memories SET kind = ?, topics = ? WHERE id = ? AND text = ?').run(kind, topics, id, text)
  }

  setting(name: string): string | undefined {
    return this.#db.prepare('SELECT value FROM settings WHERE name = ?').pluck().get(name) as string | undefined
  }

  setSetting(name: string, value: string) {
    this.#db.prepare('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value').run(name, value)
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
