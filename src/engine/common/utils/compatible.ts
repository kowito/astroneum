import { isFunction } from './typeChecks'

export const DEFAULT_REQUEST_ID = -1

export function requestAnimationFrame (fn: (params: unknown) => unknown): number {
  if (isFunction(window.requestAnimationFrame)) {
    return window.requestAnimationFrame(fn)
  }
  return window.setTimeout(fn, 20)
}
