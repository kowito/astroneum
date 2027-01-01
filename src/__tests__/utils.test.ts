import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { deepSet, deepClone, rafMergeTick } from '../utils'
import type { CandleData } from '../types'

describe('deepSet', () => {
  it('sets a top-level key', () => {
    const obj: Record<string, unknown> = {}
    deepSet(obj, 'a', 1)
    assert.equal(obj.a, 1)
  })

  it('sets a nested key, creating intermediate objects', () => {
    const obj: Record<string, unknown> = {}
    deepSet(obj, 'a.b.c', 42)
    assert.equal((obj as { a: { b: { c: number } } }).a.b.c, 42)
  })

  it('overwrites an existing value', () => {
    const obj = { a: { b: 1 } }
    deepSet(obj, 'a.b', 99)
    assert.equal(obj.a.b, 99)
  })
})

describe('deepClone', () => {
  it('clones a primitive', () => {
    assert.equal(deepClone(5), 5)
    assert.equal(deepClone('hello'), 'hello')
    assert.equal(deepClone(null), null)
  })

  it('clones an array deeply', () => {
    const arr = [1, [2, 3]]
    const clone = deepClone(arr)
    assert.deepEqual(clone, arr)
    assert.notStrictEqual(clone, arr)
    assert.notStrictEqual(clone[1], arr[1])
  })

  it('clones an object deeply', () => {
    const obj = { a: { b: 1 } }
    const clone = deepClone(obj)
    assert.deepEqual(clone, obj)
    assert.notStrictEqual(clone.a, obj.a)
  })
})

describe('rafMergeTick', () => {
  const tick = (timestamp: number, close: number): CandleData =>
    ({ timestamp, open: close, high: close + 1, low: close - 1, close, volume: 10, turnover: 100 })
  let frames: Array<() => void> = []
  const runFrame = (): void => { const due = frames; frames = []; due.forEach(frame => { frame() }) }

  beforeEach(() => {
    frames = []
    Object.assign(globalThis, { requestAnimationFrame: (cb: () => void) => frames.push(cb) })
  })
  afterEach(() => { Reflect.deleteProperty(globalThis, 'requestAnimationFrame') })

  it('merges the ticks of one bar', () => {
    const out: CandleData[] = []
    const dispatch = rafMergeTick(bar => { out.push(bar) })
    dispatch(tick(1, 5))
    dispatch(tick(1, 9))
    runFrame()
    assert.deepEqual(out, [{ timestamp: 1, open: 5, high: 10, low: 4, close: 9, volume: 20, turnover: 200 }])
  })

  it('never folds a new bar into the previous one', () => {
    const out: CandleData[] = []
    const dispatch = rafMergeTick(bar => { out.push(bar) })
    dispatch(tick(1, 5))
    dispatch(tick(2, 9))
    runFrame()
    assert.deepEqual(out, [tick(1, 5), tick(2, 9)])
  })

  it('keeps a tick dispatched from the callback', () => {
    const out: number[] = []
    const dispatch = rafMergeTick(bar => {
      out.push(bar.close)
      if (bar.close === 5) dispatch(tick(1, 6))
    })
    dispatch(tick(1, 5))
    runFrame()
    runFrame()
    assert.deepEqual(out, [5, 6])
  })
})
