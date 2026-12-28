// The model files the user has linked, and which one was used last.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Store } from './store'
import type { LinkedModel } from './types'

export class Library {
  constructor(private store: Store) {}

  get current(): string | null {
    return this.store.models().find((m) => m.current)?.path ?? null
  }

  /** Links a file if it's new, and makes it the current model. */
  use(path: string) {
    this.store.useModel(path)
  }

  forget(path: string) {
    this.store.forgetModel(path)
  }

  /** Looks up a path from the id the interface was given. */
  find(id: unknown): string | undefined {
    return this.store.models().find(({ path }) => idFor(path) === id)?.path
  }

  list(): Promise<LinkedModel[]> {
    return Promise.all(
      this.store.models().map(async ({ path, current }) => ({
        id: idFor(path),
        name: basename(path).replace(/\.gguf$/i, ''),
        bytes: await stat(path).then((s) => s.size, () => null),
        current,
      })),
    )
  }

  /** Moves the list out of the unencrypted file that early versions used. */
  importOld(file: string) {
    if (!existsSync(file)) return
    try {
      const { models, current } = JSON.parse(readFileSync(file, 'utf8'))
      const paths: string[] = Array.isArray(models) ? models.filter((m) => typeof m === 'string' && m !== current) : []
      for (const path of paths) this.use(path)
      if (typeof current === 'string') this.use(current)
    } catch {
      // Damaged: nothing worth keeping.
    }
    rmSync(file, { force: true })
  }
}

const idFor = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 16)
