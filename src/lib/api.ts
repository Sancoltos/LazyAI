import type { Bridge, EngineStatus } from '../../electron/types'

export type * from '../../electron/types'

declare global {
  interface Window {
    lazyai: Bridge
  }
}

/** Everything the app can do outside this page. */
export const bridge = () => window.lazyai

export async function watchStatus(set: (s: EngineStatus) => void) {
  // Listen first, then ask, so a change in between isn't missed.
  let heard = false
  bridge().onEngineStatus((status) => {
    heard = true
    set(status)
  })
  const now = await bridge().engineStatus()
  if (!heard) set(now)
}
