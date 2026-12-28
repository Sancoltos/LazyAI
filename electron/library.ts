// Remembers which model files the user has linked, and which one was used last.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import type { LinkedModel } from './types'

type Saved = { models: string[]; current: string | null }

export class Library {
  #saved: Saved

  constructor(private file: string) {
    this.#saved = read(file)
  }

  get current(): string | null {
    return this.#saved.current
  }

  /** Links a file if it's new, and makes it the current model. */
  use(path: string) {
    const models = this.#saved.models.includes(path) ? this.#saved.models : [...this.#saved.models, path]
    this.#save({ models, current: path })
  }

  forget(path: string) {
    const { models, current } = this.#saved
    this.#save({ models: models.filter((m) => m !== path), current: current === path ? null : current })
  }

  /** Looks up a path from the id the interface was given. */
  find(id: unknown): string | undefined {
    return this.#saved.models.find((path) => idFor(path) === id)
  }

  list(): Promise<LinkedModel[]> {
    return Promise.all(
      this.#saved.models.map(async (path) => ({
        id: idFor(path),
        name: basename(path).replace(/\.gguf$/i, ''),
        bytes: await stat(path).then((s) => s.size, () => null),
        current: path === this.#saved.current,
      })),
    )
  }

  #save(saved: Saved) {
    this.#saved = saved
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      // Written in full and then swapped in, so a crash can't leave half a file.
      writeFileSync(`${this.file}.new`, JSON.stringify(saved, null, 2))
      renameSync(`${this.file}.new`, this.file)
    } catch (e) {
      // Forgetting the choice next time is better than failing now.
      console.error('Could not save the model list:', e)
    }
  }
}

const idFor = (path: string) => createHash('sha256').update(path).digest('hex').slice(0, 16)

function read(file: string): Saved {
  try {
    const { models, current } = JSON.parse(readFileSync(file, 'utf8'))
    const valid = Array.isArray(models) ? models.filter((m) => typeof m === 'string') : []
    return { models: valid, current: valid.includes(current) ? current : null }
  } catch {
    return { models: [], current: null }
  }
}
