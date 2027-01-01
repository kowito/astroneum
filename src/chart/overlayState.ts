import type { Chart, OverlayCreate } from '@/types'
import type { Overlay } from '@/engine/component/Overlay'

import { deepClone } from '@/utils'

/** Groups of overlays that the library draws for itself, such as snap guides and position lines. */
const INTERNAL_GROUP_PREFIX = '__'

/** The part of a drawing that is saved, copied and restored. */
export type OverlayState = Pick<OverlayCreate, 'name' | 'points' | 'styles' | 'lock' | 'visible' | 'groupId' | 'extendData' | 'mode'>

/** The finished drawings of the user and the application. */
export function getDrawings(chart: Chart): Overlay[] {
  return chart.getOverlays().filter(overlay => overlay.currentStep === -1 && !overlay.groupId.startsWith(INTERNAL_GROUP_PREFIX))
}

/** A copy, so that what is saved does not change when the drawing is moved afterwards. */
export function captureDrawing({ name, points, styles, lock, visible, groupId, extendData, mode }: Overlay): OverlayState {
  return deepClone({ name, points, styles, lock, visible, groupId, extendData, mode })
}

export function restoreDrawing(chart: Chart, state: OverlayState): void {
  // currentStep -1: a drawing with a variable number of points is finished as well.
  chart.createOverlay({ ...deepClone(state), currentStep: -1 })
}
