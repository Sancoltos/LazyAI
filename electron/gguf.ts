import { open } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { basename } from 'node:path'

const DAMAGED = 'This model file is damaged or incomplete. Try downloading it again.'
const NOT_CHAT = 'This file isn’t a chat model, so it can’t be used on its own.'

/** Kinds of model that are published as GGUF but can't hold a conversation. */
const NOT_CHAT_TYPES = /^(clip|.*bert.*|t5encoder|gemma-embedding|flux|sd\d|sdxl|qwen_image|wan|ltxv|hunyuan-video|lumina2|z_image|whisper)$/

/** Checks a model file before handing it to the engine. Returns a problem, or null if it looks fine. */
export async function checkModelFile(path: string, gpuMiB = 0, ramBytes = totalmem()): Promise<string | null> {
  let head: Buffer
  let size: number
  try {
    const file = await open(path)
    try {
      size = (await file.stat()).size
      const { buffer, bytesRead } = await file.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, 0)
      head = buffer.subarray(0, bytesRead)
    } finally {
      await file.close()
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return 'That file no longer exists. Has it been moved or deleted?'
    if (code === 'EACCES' || code === 'EPERM') return 'LazyAI isn’t allowed to read that file.'
    if (code === 'EISDIR') return 'That’s a folder, not a model file.'
    return `That file couldn’t be opened (${code}).`
  }
  if (head.toString('latin1', 0, 4) !== 'GGUF')
    return 'That isn’t a GGUF model file. If you just downloaded it, the download may not have finished.'
  if (head.length < 24) return DAMAGED
  const version = head.readUInt32LE(4)
  if (version < 2 || version > 3) return `This model uses GGUF version ${version}, which LazyAI doesn’t support.`

  const part = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(basename(path))
  if (part && Number(part[1]) !== 1)
    return `This is part ${Number(part[1])} of a model that comes in ${Number(part[2])} files. Keep them all in one folder and choose part 1.`

  const facts = readFacts(head)
  if (facts['general.type'] === 'mmproj') return 'This is an add-on that lets a model see images, not a chat model. Choose the main model file instead.'
  if (facts['general.type'] === 'adapter') return NOT_CHAT
  if (NOT_CHAT_TYPES.test(facts['general.architecture'] ?? '')) return NOT_CHAT

  // Bigger than all the memory there is, less a little for the system. Anything closer is left to the engine.
  const room = ramBytes * 0.85 + gpuMiB * 1024 * 1024
  if (size > room)
    return `This model is too big for this computer. It needs more than ${gb(size)} GB of memory, and there’s about ${gb(room)} GB. Choose a smaller one.`
  return null
}

const gb = (bytes: number) => (bytes / 1e9).toFixed(bytes < 1e10 ? 1 : 0)

/** Reads the text values at the start of the metadata, which is where a model says what it is. */
function readFacts(head: Buffer): Record<string, string> {
  const facts: Record<string, string> = {}
  /** Bytes used by each GGUF number type. */
  const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }
  let at = 24
  const text = () => {
    const length = Number(head.readBigUInt64LE(at))
    if (at + 8 + length > head.length) throw new RangeError()
    const value = head.toString('utf8', at + 8, at + 8 + length)
    at += 8 + length
    return value
  }
  try {
    for (let count = Number(head.readBigUInt64LE(16)); count > 0; count--) {
      const key = text()
      const type = head.readUInt32LE(at)
      at += 4
      if (type === 8) facts[key] = text()
      else if (type in sizes) at += sizes[type]
      else break // Lists come after the part we need.
    }
  } catch {
    // Ran past the part that was read. Whatever was found is enough.
  }
  return facts
}
