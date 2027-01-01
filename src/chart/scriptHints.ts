import type { Chart } from '@/types'
import { loadedScripts } from '@/scripting/loaded'

const CANDLES = 'candle_pane'

/** Shows the tooltips that Pine scripts give their labels and table cells. Returns a function that ends it. */
export function showScriptHints (chart: Chart, container: HTMLElement): () => void {
  const box = document.createElement('div')
  box.className = 'astroneum-script-hint'
  box.setAttribute('role', 'tooltip')
  box.hidden = true
  container.appendChild(box)

  const textAt = (clientX: number, clientY: number): string | null => {
    const scripts = loadedScripts()
    if (scripts === null) return null
    for (const indicator of chart.getIndicators()) {
      if (!indicator.visible) continue
      const places = indicator.paneId === CANDLES ? [['own', CANDLES]] as const : [['own', indicator.paneId], ['candles', CANDLES]] as const
      for (const [place, paneId] of places) {
        const area = chart.getDom(paneId, 'main')?.getBoundingClientRect()
        if (area === undefined || clientX < area.left || clientX > area.right || clientY < area.top || clientY > area.bottom) continue
        const text = scripts.tooltipAt(indicator, place, clientX - area.left, clientY - area.top)
        if (text !== null) return text
      }
    }
    return null
  }
  const move = (event: MouseEvent): void => {
    const text = event.buttons === 0 ? textAt(event.clientX, event.clientY) : null
    box.hidden = text === null
    if (text === null) return
    box.textContent = text
    const area = container.getBoundingClientRect()
    const x = event.clientX - area.left
    const y = event.clientY - area.top
    // On the side of the pointer that has the room.
    box.style.left = `${Math.max(0, x + 14 + box.offsetWidth > area.width ? x - 14 - box.offsetWidth : x + 14)}px`
    box.style.top = `${Math.max(0, y + 14 + box.offsetHeight > area.height ? y - 14 - box.offsetHeight : y + 14)}px`
  }
  const leave = (): void => { box.hidden = true }
  container.addEventListener('mousemove', move)
  container.addEventListener('mouseleave', leave)
  // What was under the pointer has moved away.
  chart.subscribeAction('onVisibleRangeChange', leave)
  return () => {
    container.removeEventListener('mousemove', move)
    container.removeEventListener('mouseleave', leave)
    chart.unsubscribeAction('onVisibleRangeChange', leave)
    box.remove()
  }
}
