import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'

import type * as Frame from '../engine/common/frame'

// ---------------------------------------------------------------------------
// All charts share one animation frame: layout and drawing in the same one, and
// when there is too much to do, charts take turns.
// ---------------------------------------------------------------------------

let frames: Array<() => void> = []
let now = 0
let log: string[] = []
let frame: typeof Frame

const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
const savedNow = performance.now.bind(performance)

before(async () => {
  Object.defineProperty(globalThis, 'window', {
    value: { requestAnimationFrame: (run: () => void) => { frames.push(run); return frames.length } },
    configurable: true
  })
  performance.now = () => now
  frame = await import('../engine/common/frame')
})

after(() => {
  performance.now = savedNow
  if (savedWindow === undefined) Reflect.deleteProperty(globalThis, 'window')
  else Object.defineProperty(globalThis, 'window', savedWindow)
})

beforeEach(() => { log = [] })

/** Runs one animation frame and returns what it did. */
function next (): string[] {
  log = []
  const due = frames
  frames = []
  assert.ok(due.length <= 1, 'the page asks for one frame, not for one per canvas')
  due.forEach(run => { run() })
  return log
}

const note = (text: string, ms = 0) => (): void => { log.push(text); now += ms }

test('a canvas is drawn in the frame of the layout that changed it', () => {
  const chart = {}
  const draw = note('draw')
  frame.requestLayout(chart, () => { log.push('layout'); frame.requestDraw(chart, draw); frame.requestDraw(chart, draw) })
  assert.deepEqual(next(), ['layout', 'draw'])
  assert.deepEqual(next(), [])
})

test('motion comes before layout, and a canvas that waits for its size is drawn in the next frame', () => {
  const chart = {}
  frame.requestLayout(chart, () => { log.push('layout'); frame.requestDraw(chart, note('resized'), true) })
  frame.requestMotion(note('motion'))
  assert.deepEqual(next(), ['motion', 'layout'])
  assert.deepEqual(next(), ['resized'])
  assert.deepEqual(next(), [])
})

test('what is asked for while drawing gets a frame of its own', () => {
  const chart = {}
  frame.requestDraw(chart, () => { log.push('draw'); frame.requestLayout(chart, note('layout again')) })
  assert.deepEqual(next(), ['draw'])
  assert.deepEqual(next(), ['layout again'])
})

test('charts that do not fit in a frame take turns', () => {
  const charts = ['a', 'b', 'c', 'd', 'e'].map(name => ({ name }))
  const tick = (): void => { charts.forEach(chart => { frame.requestLayout(chart, note(chart.name, 5)) }) }
  tick()
  assert.deepEqual(next(), ['a', 'b'])
  tick()
  assert.deepEqual(next(), ['c', 'd'])
  tick()
  assert.deepEqual(next(), ['e', 'a'])
  while (next().length > 0) { /* the rest */ }
})

test('the chart in use is drawn in every frame', () => {
  const charts = ['a', 'b', 'c'].map(name => ({ name }))
  const tick = (): void => { charts.forEach(chart => { frame.requestLayout(chart, note(chart.name, 5)) }) }
  frame.setInUse(charts[2])
  tick()
  assert.deepEqual(next(), ['c', 'a'])
  tick()
  assert.deepEqual(next(), ['c', 'b'])
  while (next().length > 0) { /* the rest */ }
  frame.forget(charts[2])
})

test('a chart that is gone does nothing, and an error stops nobody else', () => {
  const [gone, broken, fine] = [{}, {}, {}]
  frame.requestLayout(gone, note('gone'))
  frame.forget(gone)
  const draw = note('cancelled')
  frame.requestDraw(fine, draw)
  frame.cancelDraw(fine, draw)
  frame.requestLayout(broken, () => { throw new Error('broken') })
  frame.requestLayout(fine, note('fine'))
  assert.throws(next, /broken/)
  assert.deepEqual(log, ['fine'])
  assert.deepEqual(next(), [])
})
