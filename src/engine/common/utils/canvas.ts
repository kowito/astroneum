import type Nullable from '../Nullable'
import { isValid } from './typeChecks'

let measureCtx: Nullable<CanvasRenderingContext2D> = null

/**
 * Get pixel ratio
 * @param canvas
 * @returns {number}
 */
export function getPixelRatio (canvas: HTMLCanvasElement): number {
  return canvas.ownerDocument.defaultView?.devicePixelRatio ?? 1
}

const _fontCache = new Map<string, string>()

export function createFont (size?: number, weight?: string | number, family?: string): string {
  const key = `${size ?? 12}:${weight ?? 'normal'}:${family ?? 'Helvetica Neue'}`
  let font = _fontCache.get(key)
  if (font === undefined) {
    font = `${weight ?? 'normal'} ${size ?? 12}px ${family ?? 'Helvetica Neue'}`
    _fontCache.set(key, font)
  }
  return font
}

let fontLoads = -1

/** How many times web fonts have arrived. Texts look different after each. */
export function countFontLoads (): number {
  if (fontLoads < 0) {
    fontLoads = 0
    document.fonts?.addEventListener('loadingdone', () => { fontLoads++ })
  }
  return fontLoads
}

/** Prices and volumes make new texts all day, so the cache starts over when it is full. */
const MAX_TEXT_WIDTHS = 5000
const _textWidthCache = new Map<string, number>()

/** Width of a text in a font made with createFont(). */
export function measureTextWidth (text: string, font: string): number {
  const key = `${font}\0${text}`
  let width = _textWidthCache.get(key)
  if (width === undefined) {
    if (!isValid(measureCtx)) {
      const canvas = document.createElement('canvas')
      const pixelRatio = getPixelRatio(canvas)
      measureCtx = canvas.getContext('2d')!
      measureCtx.scale(pixelRatio, pixelRatio)
      // Until a web font is there, texts are measured in the one that stands in for it.
      document.fonts?.addEventListener('loadingdone', () => { _textWidthCache.clear() })
    }
    measureCtx.font = font
    width = measureCtx.measureText(text).width
    if (_textWidthCache.size >= MAX_TEXT_WIDTHS) _textWidthCache.clear()
    _textWidthCache.set(key, width)
  }
  return width
}

/**
 * Measure the width of text
 * @param text
 * @returns {number}
 */
export function calcTextWidth (text: string, size?: number, weight?: string | number, family?: string): number {
  return Math.round(measureTextWidth(text, createFont(size, weight, family)))
}
