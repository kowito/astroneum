import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { captureDrawing, getDrawings, restoreDrawing } from '../chart/overlayState'
import type { Overlay } from '../engine/component/Overlay'
import type { Chart, OverlayCreate } from '../types'

// What serializeState() saves of a drawing, and what loadState() makes of it again.
describe('saved drawings', () => {
  const drawing = (overlay: Partial<Overlay>): Overlay => ({
    id: 'drawing_1', name: 'segment', currentStep: -1, groupId: 'drawing_tools', lock: false, visible: true, mode: 'normal', zLevel: 0,
    points: [{ timestamp: 1, value: 100 }, { timestamp: 2, value: 200 }],
    styles: { line: { color: '#ff0000' } },
    ...overlay
  } as Overlay)
  const createChart = (overlays: Overlay[]): { chart: Chart, created: OverlayCreate[] } => {
    const created: OverlayCreate[] = []
    const chart = {
      getOverlays: () => overlays,
      createOverlay: (overlay: OverlayCreate) => { created.push(overlay); return 'id' }
    } as unknown as Chart
    return { chart, created }
  }

  it('leave out unfinished drawings and what the library draws for itself', () => {
    const { chart } = createChart([drawing({ id: 'a' }), drawing({ id: 'b', currentStep: 2 }), drawing({ id: 'c', groupId: '__snap__' })])
    assert.deepEqual(getDrawings(chart).map(({ id }) => id), ['a'])
  })

  it('come back complete after a round trip through JSON', () => {
    const original = drawing({ lock: true, visible: false, mode: 'weak_magnet', extendData: { text: 'note' } })
    const saved = JSON.parse(JSON.stringify(captureDrawing(original))) as ReturnType<typeof captureDrawing>
    const { chart, created } = createChart([])
    restoreDrawing(chart, saved)
    const { id, zLevel, ...kept } = original
    assert.deepEqual(created, [kept])
  })

  it('do not change when the drawing is moved afterwards', () => {
    const original = drawing({})
    const saved = captureDrawing(original)
    original.points[0].value = 999
    assert.equal(saved.points?.[0].value, 100)
  })
})
