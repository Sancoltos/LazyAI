// Finds out what this computer can run. Used only on this computer and never sent anywhere.
import { execFile } from 'node:child_process'
import { statfs } from 'node:fs/promises'
import { cpus, homedir, totalmem } from 'node:os'
import { join } from 'node:path'
import type { Hardware } from './types'

const MIB = 1024 * 1024

export async function detectHardware(engineDir: string): Promise<Hardware> {
  const [devices, disk] = await Promise.all([listDevices(engineDir), statfs(homedir()).catch(() => null)])
  return {
    cpu: cpus()[0]?.model.trim() || 'Unknown processor',
    ramMiB: Math.round(totalmem() / MIB),
    gpu: parseGpu(devices),
    diskFreeMiB: disk && Math.floor((disk.bavail * disk.bsize) / MIB),
  }
}

/** Asks the engine itself, since what matters is the hardware it can use. */
function listDevices(engineDir: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      join(engineDir, 'llama-server'),
      ['--log-verbosity', '5', '--list-devices'],
      { cwd: engineDir, timeout: 15_000, windowsHide: true },
      // No output, for whatever reason, means no usable graphics card.
      (_, stdout, stderr) => resolve(`${stderr}\n${stdout}`),
    )
  })
}

export function parseGpu(output: string): Hardware['gpu'] {
  // Vulkan's log says which devices are built-in graphics ("uma: 1"). Those borrow ordinary memory and
  // are barely faster than the processor, so they don't count.
  const builtIn = new Set([...output.matchAll(/ggml_vulkan: (\d+) = .*\| uma: 1 \|/g)].map((m) => `Vulkan${m[1]}`))
  const found = [...output.matchAll(/^\s+(\w+): (.+) \((\d+) MiB, \d+ MiB free\)\s*$/gm)]
    .map(([, id, name, memory]) => ({ id, name, memoryMiB: Number(memory) }))
    .filter(({ id }) => /^(Vulkan|MTL|Metal|CUDA)\d*$/.test(id) && !builtIn.has(id))
    .sort((a, b) => b.memoryMiB - a.memoryMiB)[0]
  return found ? { name: found.name, memoryMiB: found.memoryMiB, sharesRam: /^(MTL|Metal)/.test(found.id) } : null
}
