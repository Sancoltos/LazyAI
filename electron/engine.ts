// Starts, watches and stops the bundled llama.cpp server.
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { checkModelFile } from './gguf'
import { call, readAll, type Endpoint } from './http'
import type { EngineStatus } from './types'

/** Context window in tokens. Doubling it from 8K costs these models only 100 to 500 MB. */
const CONTEXT = 16384
/** Prompt cache in RAM (MiB). The server's own default of 8 GB is far too much for a desktop. */
const PROMPT_CACHE = 1024
const LOG_LINES = 200
/** A crash is recovered from once. Crashing again this soon means something is really wrong. */
const CRASH_WINDOW = 60_000

type Running = { child: ChildProcess; endpoint: Endpoint; stop: AbortController; exited: Promise<void> }

export class Engine {
  status: EngineStatus = { state: 'none' }
  #running: Running | null = null
  /** Loads and stops run strictly one after another. */
  #queue: Promise<unknown> = Promise.resolve()
  #lastCrash = -Infinity

  constructor(
    private dir: string,
    private onStatus: (status: EngineStatus) => void = () => {},
    /** Memory on the graphics card, for judging whether a model can possibly fit. */
    private gpuMiB: () => Promise<number> = async () => 0,
  ) {}

  /** The engine's address, once the model is ready. */
  get endpoint(): Endpoint | null {
    return this.status.state === 'ready' && this.#running ? this.#running.endpoint : null
  }

  /** Replaces any running engine. Resolves once the process has started; progress comes by status. */
  load(path: string): Promise<void> {
    return this.#enqueue(async () => {
      await this.#stop()
      this.#lastCrash = -Infinity
      const model = basename(path)
      this.#set({ state: 'loading', model })
      await this.#launch(path, model)
    })
  }

  async #launch(path: string, model: string) {
    const gpuMiB = await this.gpuMiB()
    const problem = await checkModelFile(path, gpuMiB)
    if (problem) return this.#set({ state: 'failed', model, message: problem })
    this.#start(path, model, { port: await freePort(), key: randomBytes(32).toString('hex') }, gpuMiB > 0)
  }

  /** Restarts after a crash, unless something else has been asked for in the meantime. */
  #recover(path: string, model: string) {
    this.#lastCrash = performance.now()
    const status: EngineStatus = { state: 'loading', model, recovering: true }
    this.#set(status)
    void this.#enqueue(async () => {
      if (this.status === status) await this.#launch(path, model)
    })
  }

  shutdown(): Promise<void> {
    return this.#enqueue(() => this.#stop())
  }

  #enqueue(job: () => Promise<void>): Promise<void> {
    const result = this.#queue.then(job)
    this.#queue = result.catch(() => {})
    return result
  }

  #set(status: EngineStatus) {
    this.status = status
    this.onStatus(status)
  }

  async #stop() {
    const running = this.#running
    if (!running) return
    running.stop.abort()
    running.child.kill('SIGKILL')
    // Wait for it to exit so its memory is free before anything else loads.
    await running.exited
  }

  #start(path: string, model: string, endpoint: Endpoint, hasGpu: boolean) {
    // Settings left in the user's environment must not be able to change how we run.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^LLAMA_/i.test(name)))
    const args = [
      ['--model', path],
      ['--host', '127.0.0.1', '--port', endpoint.port],
      ['--ctx-size', CONTEXT, '--parallel', 1],
      ['--cache-ram', PROMPT_CACHE],
      ['--cors-origins', 'localhost'],
      ['--offline', '--no-ui', '--no-slots'],
      // The engine can't stop in the middle of a batch, and on a processor a full one takes seconds.
      hasGpu ? [] : ['--batch-size', 128, '--ubatch-size', 128],
    ]
    // Not detached, so on Windows Node puts it in a job object that closes with the app. Even a
    // crash can't leave a model loaded in the background.
    const child = spawn(join(this.dir, 'llama-server'), args.flat().map(String), {
      cwd: this.dir,
      env: {
        ...env,
        // Passed by environment because other programs can read command lines.
        LLAMA_API_KEY: endpoint.key,
        // On NVIDIA cards this feature saves milliseconds per message, but makes the driver
        // compile shaders for about 25 seconds the first time instead of about 5.
        GGML_VK_DISABLE_COOPMAT2: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })

    // The latest output is kept in memory only, for explaining failures. Never written to disk.
    let log: string[] = []
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (text: string) => (log = [...log, ...text.split('\n')].slice(-LOG_LINES)))
    }

    const stop = new AbortController()
    let wasReady = false
    const exited = new Promise<void>((resolve) => {
      let startError: Error | undefined
      const finish = () => {
        const wanted = stop.signal.aborted
        stop.abort()
        this.#running = null
        if (wanted) this.#set({ state: 'none' })
        else if (wasReady && performance.now() - this.#lastCrash > CRASH_WINDOW) this.#recover(path, model)
        else {
          const message = startError ? `The engine couldn’t be started (${startError.message}).` : explainExit(wasReady, log.join('\n'))
          this.#set({ state: 'failed', model, message })
        }
        resolve()
      }
      child.once('error', (e) => {
        startError ??= e
        // A process that never started gives no 'close' event.
        if (child.pid === undefined) finish()
      })
      if (child.pid !== undefined) child.once('close', finish)
    })
    this.#running = { child, endpoint, stop, exited }

    void untilReady(endpoint, stop.signal)
      .then(() => warmUp(endpoint, stop.signal))
      .then(() => {
        if (stop.signal.aborted) return
        wasReady = true
        this.#set({ state: 'ready', model })
      })
      .catch(() => {}) // Stopped or crashed: the exit handler reports it.
  }
}

async function untilReady(endpoint: Endpoint, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted()
    try {
      const res = await call(endpoint, 'GET', '/health', { signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) })
      res.resume()
      if (res.statusCode === 200) return
    } catch {
      // Not listening yet.
    }
    await sleep(100, undefined, { signal })
  }
}

/**
 * Runs throwaway prompts of a few sizes. The first time a graphics card meets each size, its driver
 * spends seconds compiling shaders, and that should happen while loading rather than mid-chat.
 * Once compiled, all of this takes well under a second.
 */
async function warmUp(endpoint: Endpoint, signal: AbortSignal) {
  for (const [step, words] of [30, 31, 2, 8, 150, 600, 800].entries()) {
    const started = performance.now()
    const body = { prompt: 'river '.repeat(words), n_predict: 4, cache_prompt: false }
    await readAll(await call(endpoint, 'POST', '/completion', { body, signal }))
    // The repeat shows the true speed. If it's slow there is no fast graphics card, so there is
    // nothing to compile and the longer prompts would only hold up every launch.
    if (step === 1 && performance.now() - started > 300) return
  }
}

export function explainExit(wasReady: boolean, log: string): string {
  if (/OutOf(Device|Host)Memory|out of memory|(failed|unable) to allocate|bad_alloc/i.test(log))
    return 'This model needs more memory than is available. Close other apps or choose a smaller model.'
  if (/unknown (model architecture|pre-tokenizer)/i.test(log))
    return 'This version of LazyAI doesn’t support this type of model yet.'
  if (/corrupted or incomplete|not within the file bounds/i.test(log))
    return 'This model file is damaged or incomplete. Try downloading it again.'
  if (wasReady) return 'The engine keeps stopping unexpectedly. Try again, or choose a different model.'
  return 'This model couldn’t be loaded. The file may be damaged, or may not be a chat model.'
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('No port'))))
    })
  })
}
