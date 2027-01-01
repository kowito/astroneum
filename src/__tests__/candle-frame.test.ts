import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { CandleFrame, type BarRenderData } from '../engine/common/candleFrame'
import { BYTES_PER_BAR, COLOR_BYTE_OFF, parseColor } from '../engine/common/candleShaders'

const bar = (centerX: number, overrides: Partial<BarRenderData> = {}): BarRenderData => ({
  centerX,
  open: 100,
  high: 103,
  low: 98,
  close: 101,
  wickColor: '#000000',
  bodyColor: '#00ff00',
  borderColor: '#00ff00',
  ...overrides
})

const bars = (offset = 0): BarRenderData[] => [0, 1, 2, 3].map(index => bar(offset + index * 10))

describe('CandleFrame', () => {
  it('packs bars relative to the first one', () => {
    const frame = new CandleFrame()
    assert.equal(frame.pack([bar(50), bar(60, { open: 104.5 })]), true)
    assert.equal(frame.count, 2)
    assert.equal(frame.originX, 50)
    assert.equal(frame.originPrice, 100)

    const bytes = frame.bytes()
    assert.equal(bytes.byteLength, 2 * BYTES_PER_BAR)
    const second = new Float32Array(bytes.buffer, BYTES_PER_BAR, 5)
    assert.deepEqual([...second], [10, 4.5, 3, -2, 1])
    assert.deepEqual([...bytes.subarray(COLOR_BYTE_OFF + 4, COLOR_BYTE_OFF + 8)], [0, 255, 0, 255])
  })

  it('needs no upload for a pan, but a new frame', () => {
    const frame = new CandleFrame()
    frame.pack(bars())
    assert.equal(frame.shouldDraw(1, 2), true)
    assert.equal(frame.pack(bars(7)), false)
    assert.equal(frame.originX, 7)
    assert.equal(frame.shouldDraw(1, 2), true)
  })

  it('needs nothing when nothing changed', () => {
    const frame = new CandleFrame()
    frame.pack(bars())
    frame.shouldDraw(1, 2)
    assert.equal(frame.pack(bars()), false)
    assert.equal(frame.shouldDraw(1, 2), false)
    assert.equal(frame.shouldDraw(1, 3), true)
    frame.invalidate()
    assert.equal(frame.shouldDraw(1, 3), true)
  })

  it('notices a change in any bar and any field', () => {
    const changes: Array<Partial<BarRenderData>> = [
      { high: 105 }, { low: 90 }, { close: 99 }, { wickColor: '#ff0000' }, { bodyColor: '#ff0000' }, { borderColor: '#ff0000' }
    ]
    for (const index of [0, 1, 3]) {
      for (const change of changes) {
        const frame = new CandleFrame()
        frame.pack(bars())
        frame.shouldDraw(0)
        const next = bars()
        next[index] = { ...next[index], ...change }
        assert.equal(frame.pack(next), true, `bar ${index}: ${JSON.stringify(change)}`)
        assert.equal(frame.shouldDraw(0), true)
      }
    }
  })

  it('draws once more when the last bars disappear', () => {
    const frame = new CandleFrame()
    frame.pack(bars())
    frame.shouldDraw(0)
    assert.equal(frame.pack([]), true)
    assert.equal(frame.count, 0)
    assert.equal(frame.shouldDraw(0), true)
    assert.equal(frame.shouldDraw(0), false)
  })

  it('grows with the number of bars', () => {
    const frame = new CandleFrame()
    frame.pack(bars())
    const many = Array.from({ length: 1500 }, (_, index) => bar(index))
    assert.equal(frame.pack(many), true)
    assert.equal(frame.bytes().byteLength, 1500 * BYTES_PER_BAR)
    assert.equal(frame.pack(many), false)
  })

  it('keeps small price steps on expensive instruments apart', () => {
    const frame = new CandleFrame()
    frame.pack([bar(0, { open: 15_000_000.25, close: 15_000_000.5 })])
    const values = new Float32Array(frame.bytes().buffer, 0, 5)
    assert.equal(values[4] - values[1], 0.25)
  })
})

describe('parseColor', () => {
  const close = (actual: readonly number[], expected: number[]): void => {
    actual.forEach((value, index) => { assert.ok(Math.abs(value - expected[index]) < 0.005, `${actual.join()} ≠ ${expected.join()}`) })
  }

  it('reads every hex notation', () => {
    close(parseColor('#2962FF'), [0x29 / 255, 0x62 / 255, 1, 1])
    close(parseColor('#2962ff80'), [0x29 / 255, 0x62 / 255, 1, 0.5])
    close(parseColor('#f00'), [1, 0, 0, 1])
    close(parseColor('#F008'), [1, 0, 0, 0x88 / 255])
  })

  it('reads rgb() and rgba() in the old and the new notation', () => {
    close(parseColor('rgb(255, 0, 51)'), [1, 0, 0.2, 1])
    close(parseColor('RGBA(255,0,51,.5)'), [1, 0, 0.2, 0.5])
    close(parseColor('rgb(255 0 51 / 50%)'), [1, 0, 0.2, 0.5])
    close(parseColor('rgb(100%, 0%, 20%)'), [1, 0, 0.2, 1])
    close(parseColor('rgba(0,0,0,0)'), [0, 0, 0, 0])
  })

  it('treats transparent and an empty colour as invisible', () => {
    assert.deepEqual(parseColor('transparent'), [0, 0, 0, 0])
    assert.deepEqual(parseColor('Transparent '), [0, 0, 0, 0])
    assert.deepEqual(parseColor(''), [0, 0, 0, 0])
  })

  it('falls back to black without a document to resolve a name', () => {
    assert.deepEqual(parseColor('teal'), [0, 0, 0, 1])
  })
})
