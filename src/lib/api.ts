import type { Bridge, EngineStatus } from '../../electron/types'

export type { ChatEvent, ChatMessage, EngineStatus } from '../../electron/types'

declare global {
  interface Window {
    lazyai: Bridge
  }
}

export const pickModel: Bridge['pickModel'] = () => window.lazyai.pickModel()
export const stopGeneration: Bridge['stopGeneration'] = () => window.lazyai.stopGeneration()
export const sendMessage: Bridge['sendMessage'] = (...args) => window.lazyai.sendMessage(...args)

export async function watchStatus(set: (s: EngineStatus) => void) {
  // Listen first, then ask, so a change in between isn't missed.
  let heard = false
  window.lazyai.onEngineStatus((status) => {
    heard = true
    set(status)
  })
  const now = await window.lazyai.engineStatus()
  if (!heard) set(now)
}
