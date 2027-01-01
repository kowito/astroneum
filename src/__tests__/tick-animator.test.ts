import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it, mock } from 'node:test'

import { TickAnimator } from '../engine/common/TickAnimator'
import type { CandleData } from '../types'

const bar = (timestamp: number, close: number): CandleData =>
  ({ timestamp, open: 100, high: close + 1, low: 99, close, volume: 10, turnover: 1000 })

describe('TickAnimator', () => {
  let frames: Array<() => void> = []
  let now = 0
  const advance = (ms: number): void => {
    now += ms
    const due = frames
    frames = []
    due.forEach(frame => { frame() })
  }

  beforeEach(() => {
    frames = []
    now = 0
    Object.assign(globalThis, {
      requestAnimationFrame: (cb: () => void) => frames.push(cb),
      cancelAnimationFrame: () => { frames = [] }
    })
    mock.method(performance, 'now', () => now)
  })
  afterEach(() => {
    mock.restoreAll()
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
  })

  it('delivers the final values of a bar when the next one opens', () => {
    const out: CandleData[] = []
    const animator = new TickAnimator(frame => { out.push(frame) }, { duration: 100 })
    animator.feed(bar(1, 101))
    advance(200)
    animator.feed(bar(1, 150)) // no frame runs before the next bar, as in a background tab
    animator.feed(bar(2, 101))
    assert.deepEqual(out[out.length - 1], bar(1, 150))
  })

  it('delivers the exact target once', () => {
    const out: CandleData[] = []
    const animator = new TickAnimator(frame => { out.push(frame) }, { duration: 100 })
    animator.feed(bar(1, 101))
    advance(200)
    assert.deepEqual(out, [bar(1, 101)])
    assert.equal(frames.length, 0)
  })

  it('hands out a new object per frame', () => {
    const out: CandleData[] = []
    const animator = new TickAnimator(frame => { out.push(frame) }, { duration: 100, easing: 'linear' })
    animator.feed(bar(1, 100))
    advance(200)
    animator.feed(bar(1, 110))
    advance(50)
    advance(50)
    assert.deepEqual(out.map(frame => frame.close), [100, 105, 110])
  })

  it('does not restart when cancelled from the callback', () => {
    const animator: TickAnimator = new TickAnimator(() => { animator.cancel() }, { duration: 100 })
    animator.feed(bar(1, 101))
    advance(10)
    assert.equal(frames.length, 0)
  })
})
