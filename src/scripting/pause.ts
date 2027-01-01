/**
 * Gives the page a moment to draw and to react to input in the middle of long
 * work. Nobody is waiting for that on a hidden page, where timers are slow too.
 */
export async function pause (): Promise<void> {
  if (typeof document !== 'undefined' && document.hidden) return
  const { scheduler } = globalThis as { scheduler?: { yield?: () => Promise<void> } }
  if (typeof scheduler?.yield === 'function') {
    await scheduler.yield()
  } else {
    await new Promise(resolve => { setTimeout(resolve) })
  }
}
