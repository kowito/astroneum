// ---------------------------------------------------------------------------
// One GPUDevice for the whole page, and the pipelines built on it. Candles and
// indicators of every chart share them, so another pane costs no adapter
// request and no shader compilation.
// ---------------------------------------------------------------------------

import { isValid } from './utils/typeChecks'

let _devicePromise: Promise<GPUDevice> | null = null

export function hasWebGPU (): boolean {
  return typeof navigator !== 'undefined' && 'gpu' in navigator && isValid(navigator.gpu)
}

export async function getSharedGPUDevice (): Promise<GPUDevice> {
  _devicePromise ??= (async () => {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
    if (adapter === null) throw new Error('[astroneum] No GPU adapter')
    const device = await adapter.requestDevice()
    void device.lost.then(() => { _devicePromise = null })
    return device
  })()
  return await _devicePromise
}

const _resources = new WeakMap<GPUDevice, Map<string, Promise<unknown>>>()

/** What `create` makes for a device is made once and then shared. */
export async function oncePerDevice<T> (device: GPUDevice, key: string, create: () => Promise<T>): Promise<T> {
  let resources = _resources.get(device)
  if (resources === undefined) {
    resources = new Map()
    _resources.set(device, resources)
  }
  let resource = resources.get(key) as Promise<T> | undefined
  if (resource === undefined) {
    resource = create()
    resources.set(key, resource)
  }
  return await resource
}

/** Blending for colours that are not premultiplied, as in the WebGL2 renderers (setupBlending). */
export const ALPHA_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
}
