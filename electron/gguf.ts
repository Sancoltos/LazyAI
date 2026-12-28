import { open } from 'node:fs/promises'

/** Quick check of a model file before handing it to the engine. Returns a problem, or null if fine. */
export async function checkModelFile(path: string): Promise<string | null> {
  const head = Buffer.alloc(8)
  try {
    const file = await open(path)
    try {
      await file.read(head, 0, 8, 0)
    } finally {
      await file.close()
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return 'That file no longer exists. Has it been moved or deleted?'
    if (code === 'EACCES' || code === 'EPERM') return 'LazyAI isn’t allowed to read that file.'
    return `That file couldn’t be opened (${code}).`
  }
  if (head.toString('latin1', 0, 4) !== 'GGUF')
    return 'That isn’t a GGUF model file. If you just downloaded it, the download may not have finished.'
  const version = head.readUInt32LE(4)
  if (version < 2 || version > 3) return `This model uses GGUF version ${version}, which LazyAI doesn’t support.`
  return null
}
