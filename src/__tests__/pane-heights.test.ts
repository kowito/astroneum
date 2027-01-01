import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { fitPaneHeights } from '../engine/pane/paneHeights'

describe('fitPaneHeights', () => {
  it('leaves panes alone that fit', () => {
    assert.deepEqual(fitPaneHeights([100, 50], 200, 30), [100, 50])
    assert.deepEqual(fitPaneHeights([100, 70], 200, 30), [100, 70])
    assert.deepEqual(fitPaneHeights([], 200, 30), [])
  })

  it('shrinks all panes in proportion and keeps a share for the candles', () => {
    assert.deepEqual(fitPaneHeights([100, 100, 100], 200, 30), [40, 40, 40])
    assert.deepEqual(fitPaneHeights([200, 100], 150, 30), [60, 30])
  })

  it('gives everything to the panes while the candles are hidden', () => {
    assert.deepEqual(fitPaneHeights([200], 100, 0), [100])
  })

  it('never returns a negative height', () => {
    assert.deepEqual(fitPaneHeights([100, 100], 0, 30), [0, 0])
    assert.deepEqual(fitPaneHeights([100, 100], 20, 30), [0, 0])
    assert.deepEqual(fitPaneHeights([0], 20, 30), [0])
  })
})
