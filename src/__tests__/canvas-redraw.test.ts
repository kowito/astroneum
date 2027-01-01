import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'

import type Canvas from '../engine/common/Canvas'

// ---------------------------------------------------------------------------
// A canvas that is touched goes through the GPU again, even if it ends up
// looking the same. Canvas skips the ones that cannot have changed.
// ---------------------------------------------------------------------------

let frames: Array<() => void> = []
const runFrames = (): void => { const due = frames; frames = []; due.forEach(frame => { frame() }) }

const saved = new Map<string, PropertyDescriptor | undefined>()
function stub (name: string, value: unknown): void {
  saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

/** A canvas element that records the calls on its context. */
function createElement (): unknown {
  const calls: string[] = []
  const record = (name: string) => () => { calls.push(name) }
  const ctx = Object.fromEntries(
    ['fill', 'stroke', 'fillRect', 'strokeRect', 'fillText', 'strokeText', 'drawImage', 'putImageData', 'clearRect', 'setTransform'].map(name => [name, record(name)])
  )
  const listeners = new Map<string, () => void>()
  return {
    calls,
    style: {},
    width: 0,
    height: 0,
    ownerDocument: { defaultView: { devicePixelRatio: 1 } },
    getContext: () => ctx,
    addEventListener: (name: string, listener: () => void) => { listeners.set(name, listener) },
    dispatch: (name: string) => { listeners.get(name)?.() }
  }
}

interface FakeElement { calls: string[], dispatch: (name: string) => void }
let CanvasClass: typeof Canvas

before(async () => {
  stub('document', { createElement, body: {} })
  stub('window', {
    requestAnimationFrame: (frame: () => void) => { frames.push(frame); return frames.length },
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ addListener: () => {}, removeListener: () => {} })
  })
  stub('ResizeObserver', class { observe (): void {} unobserve (): void {} disconnect (): void {} })
  CanvasClass = (await import('../engine/common/Canvas')).default
})

after(() => {
  saved.forEach((descriptor, name) => {
    if (descriptor === undefined) Reflect.deleteProperty(globalThis, name)
    else Object.defineProperty(globalThis, name, descriptor)
  })
})

/** Asks for a redraw, and returns the calls that it made. */
function redraw (canvas: Canvas): string[] {
  const { calls } = canvas.getElement() as unknown as FakeElement
  calls.length = 0
  canvas.update(100, 50)
  runFrames()
  return [...calls]
}

test('a canvas that was empty and stays empty is left alone', () => {
  let visible = false
  const canvas: Canvas = new CanvasClass({}, () => { if (visible) canvas.getContext().fillRect(0, 0, 1, 1) })
  redraw(canvas)
  assert.deepEqual(redraw(canvas), [])

  visible = true
  assert.deepEqual(redraw(canvas), ['fillRect'])
  assert.deepEqual(redraw(canvas), ['clearRect', 'fillRect'])

  visible = false
  assert.deepEqual(redraw(canvas), ['clearRect'], 'the last picture has to go')
  assert.deepEqual(redraw(canvas), [])
})

test('a canvas that describes its content is drawn when the description changes', () => {
  let content = 'a'
  let draws = 0
  const canvas: Canvas = new CanvasClass({}, () => { draws++; canvas.getContext().stroke() }, () => content)
  redraw(canvas)
  redraw(canvas)
  assert.equal(draws, 1)

  content = 'b'
  assert.deepEqual(redraw(canvas), ['clearRect', 'stroke'])
  assert.equal(draws, 2)
})

test('a new size and a lost picture are always drawn', () => {
  let draws = 0
  const canvas: Canvas = new CanvasClass({}, () => { draws++; canvas.getContext().stroke() }, () => 'same')
  redraw(canvas)

  canvas.update(200, 50)
  runFrames()
  assert.equal(draws, 2)

  ;(canvas.getElement() as unknown as FakeElement).dispatch('contextrestored')
  runFrames()
  assert.equal(draws, 3)
})

test('a drawing that fails is tried again', () => {
  let fails = true
  let draws = 0
  const canvas: Canvas = new CanvasClass({}, () => {
    draws++
    if (fails) throw new Error('broken')
  }, () => 'same')
  assert.throws(() => redraw(canvas), /broken/)
  fails = false
  redraw(canvas)
  assert.equal(draws, 2)
})
