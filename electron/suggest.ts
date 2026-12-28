// Picks models that suit this computer. Pure arithmetic on local facts: nothing is sent anywhere.
import { CATALOG, type CatalogModel } from './catalog'
import type { Hardware, Suggestion, Suggestions } from './types'

const MIB = 1024 * 1024
/** Kept free on a graphics card: the engine's own 1 GB margin, plus what the desktop uses. */
const GPU_RESERVE = 1024 + 600
/** More than half of the computer's memory is left for the system, this app and everything else. */
const RAM_SHARE = 0.45
/** Kept free on the drive after a download. */
const DISK_RESERVE = 5 * 1024
/** Rough, deliberately cautious reading speeds in MiB/s, to rule out models that would crawl. */
const GPU_SPEED = 150_000
const CPU_SPEED = 30_000
/** Words per second, near enough: comfortable to read along with, and the slowest worth offering. */
const COMFORTABLE = 10
const TOLERABLE = 5

type Fit = { model: CatalogModel; fits: boolean; allOnGpu: boolean; speed: number }

function assess(model: CatalogModel, { ramMiB, gpu }: Hardware): Fit {
  const total = model.gpuMiB + model.hostMiB
  const ram = ramMiB * RAM_SHARE
  const vram = gpu ? Math.max(0, gpu.memoryMiB - GPU_RESERVE) : 0
  const share = Math.min(1, vram / model.gpuMiB)
  const allOnGpu = share === 1 && (gpu!.sharesRam || model.hostMiB <= ram)
  // On Macs the graphics memory is the ordinary memory, so it can't be counted twice.
  const fits = allOnGpu || (gpu?.sharesRam ? total <= vram : total <= vram + ram)
  const seconds = (model.activeMiB * share) / GPU_SPEED + (model.activeMiB * (1 - share)) / CPU_SPEED
  return { model, fits, allOnGpu, speed: 1 / seconds }
}

export function suggest(hardware: Hardware, catalog = CATALOG): Suggestions {
  const hasRoom = (m: CatalogModel) =>
    hardware.diskFreeMiB === null || m.downloadBytes / MIB + DISK_RESERVE <= hardware.diskFreeMiB
  const fitting = catalog.map((m) => assess(m, hardware)).filter((f) => f.fits)
  const options = fitting.filter((f) => hasRoom(f.model))

  const notes: string[] = []
  if (!hardware.gpu) notes.push('No supported graphics card was found, so these are chosen to run on your processor.')
  if (options.length < fitting.length) notes.push('Some models were left out because the drive is low on space.')
  if (!fitting.length) notes.push('This computer has less memory than any of our models need.')
  const note = notes.join(' ') || null
  if (!options.length) return { hardware, list: [], note }

  const best =
    options.findLast((f) => f.allOnGpu && f.speed >= COMFORTABLE) ??
    options.findLast((f) => f.speed >= COMFORTABLE) ??
    options[0]
  const rank = options.indexOf(best)
  const smaller = options.slice(0, rank).findLast((f) => f.model.gpuMiB <= best.model.gpuMiB * 0.65)
  const larger = options.slice(rank + 1).findLast((f) => f.speed >= TOLERABLE)

  const list = [
    describe('best', best, best.allOnGpu
      ? 'The most capable model that fits entirely on your graphics card, so replies are quick.'
      : 'The most capable model that should still feel responsive on this computer.'),
  ]
  if (smaller) list.push(describe('smaller', smaller, 'Quicker replies and less memory, but simpler answers.'))
  if (larger)
    list.push(describe('larger', larger, best.allOnGpu && !larger.allOnGpu
      ? 'Better answers, but it only partly fits on your graphics card, so replies are slower.'
      : 'Better answers, but slower replies and more memory.'))
  return { hardware, list, note }
}

function describe(kind: Suggestion['kind'], { model }: Fit, reason: string): Suggestion {
  const { id, name, file, quantization, licence, downloadBytes } = model
  return { kind, id, name, file, quantization, licence, downloadBytes, memoryMiB: model.gpuMiB + model.hostMiB, reason }
}
