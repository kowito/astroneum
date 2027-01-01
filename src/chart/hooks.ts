import { useEffect, useRef, useState } from 'react'

import type { Nullable, Chart } from '@/types'
import type ChartImp from '@/engine/Chart'
import type { Overlay } from '@/engine/component/Overlay'

import { captureDrawing, getDrawings, restoreDrawing, type OverlayState } from './overlayState'

// ---------------------------------------------------------------------------
// useClockTick
// ---------------------------------------------------------------------------

/**
 * Returns a HH:MM:SS string that updates every second.
 */
export function useClockTick(): string {
  const [clockTime, setClockTime] = useState('')
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    const tick = (): void => {
      const now = new Date()
      setClockTime(
        `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`
      )
    }
    tick()
    intervalRef.current = setInterval(tick, 1000)
    return () => {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
    }
  }, [])

  return clockTime
}

// ---------------------------------------------------------------------------
// useKeyboardShortcuts
// ---------------------------------------------------------------------------

const SCROLL_DISTANCE = 200   // CSS pixels per arrow-key press

/** The root elements of the mounted charts. */
const mountedRoots = new Set<HTMLElement>()
/** The chart that the keyboard belongs to: where the user last pressed the pointer. */
let activeRoot: HTMLElement | null = null
let pointerSeen = false

function trackActiveRoot(event: PointerEvent): void {
  pointerSeen = true
  activeRoot = [...mountedRoots].find(root => event.composedPath().includes(root)) ?? null
}

function isActive(root: HTMLElement): boolean {
  if (root.contains(document.activeElement)) return true
  // Before the first press, a chart that is alone on the page needs no click.
  return pointerSeen ? activeRoot === root : mountedRoots.size === 1
}

function isTyping(): boolean {
  const element = document.activeElement
  return element instanceof HTMLElement &&
    (element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName))
}

function getEventOverlays(chart: Chart): { selected: Nullable<Overlay>; drawing: Nullable<Overlay> } {
  // The store knows them; the public chart interface has no method for it.
  const store = (chart as ChartImp).getChartStore()
  return {
    selected: store.getClickOverlayInfo().overlay,
    drawing: store.getProgressOverlayInfo()?.overlay ?? null
  }
}

async function copyDrawings(chart: Chart): Promise<void> {
  const overlays = getDrawings(chart).map(captureDrawing)
  if (overlays.length > 0) await navigator.clipboard.writeText(JSON.stringify({ overlays }))
}

async function pasteDrawings(chart: Chart): Promise<void> {
  const state = JSON.parse(await navigator.clipboard.readText()) as { overlays?: OverlayState[] } | null
  if (!Array.isArray(state?.overlays)) return
  state.overlays.forEach(overlay => { restoreDrawing(chart, overlay) })
}

/**
 * Registers keyboard shortcuts for chart navigation.
 *
 * | Shortcut            | Action                                    |
 * |---------------------|-------------------------------------------|
 * | Delete / Backspace  | Remove the selected drawing               |
 * | Escape              | Cancel the drawing in progress            |
 * | Arrow Left / Right  | Pan chart by one step                     |
 * | Page Up / Down      | Scroll by five steps                      |
 * | Home / End          | Jump to start / end of data               |
 * | Ctrl/Cmd+C, +V      | Copy and paste the drawings               |
 *
 * They work on the chart that the user pressed last, and not while typing or
 * while one of the chart's dialogs is open. Zooming with the wheel is part of
 * the engine.
 */
export function useKeyboardShortcuts(
  widgetRef: React.RefObject<Nullable<Chart>>,
  rootRef: React.RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    const root = rootRef.current
    if (root === null) return

    const handleKeyDown = (event: KeyboardEvent): void => {
      const widget = widgetRef.current
      if (
        widget === null || event.defaultPrevented || !isActive(root) || isTyping() ||
        root.querySelector('.astroneum-modal') !== null
      ) return

      if (event.ctrlKey || event.metaKey || event.altKey) {
        if (event.altKey || event.shiftKey) return
        const key = event.key.toLowerCase()
        // Text that the user has selected on the page is what they want to copy.
        if (key === 'c' && (window.getSelection()?.isCollapsed ?? true)) {
          copyDrawings(widget).catch(() => { /* no clipboard access */ })
        } else if (key === 'v') {
          pasteDrawings(widget).catch(() => { /* no clipboard access, or not drawings */ })
        }
        return
      }

      switch (event.key) {
        case 'Delete':
        case 'Backspace': {
          const { selected } = getEventOverlays(widget)
          if (selected === null || selected.lock) return
          widget.removeOverlay({ id: selected.id })
          break
        }
        case 'Escape': {
          const { drawing } = getEventOverlays(widget)
          if (drawing === null) return
          widget.removeOverlay({ id: drawing.id })
          break
        }
        case 'ArrowLeft':
          widget.scrollByDistance(SCROLL_DISTANCE)
          break
        case 'ArrowRight':
          widget.scrollByDistance(-SCROLL_DISTANCE)
          break
        case 'PageUp':
          widget.scrollByDistance(SCROLL_DISTANCE * 5)
          break
        case 'PageDown':
          widget.scrollByDistance(-SCROLL_DISTANCE * 5)
          break
        case 'Home':
          widget.scrollToDataIndex(0)
          break
        case 'End':
          widget.scrollToRealTime()
          break
        default: return
      }
      event.preventDefault()
    }

    if (mountedRoots.size === 0) document.addEventListener('pointerdown', trackActiveRoot, true)
    mountedRoots.add(root)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      mountedRoots.delete(root)
      if (activeRoot === root) activeRoot = null
      if (mountedRoots.size === 0) {
        document.removeEventListener('pointerdown', trackActiveRoot, true)
        pointerSeen = false
      }
    }
  }, [])
}
