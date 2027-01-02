/** Whether a color is written with an alpha of 0. */
export function isTransparent (color: string): boolean {
  return color === 'transparent' ||
    color === 'none' ||
    // #rgba and #rrggbbaa
    /^#(?:[\da-f]{3}0|[\da-f]{6}00)$/i.test(color) ||
    // rgba(1, 2, 3, 0)
    /^(?:rgb|hsl)a?\((?:[^,)]+,){3}\s*0*\.?0*%?\s*\)$/i.test(color) ||
    // rgb(1 2 3 / 0), oklch(1 0 0 / 0)
    /^[a-z]+\([^/)]+\/\s*0*\.?0*%?\s*\)$/i.test(color)
}

export function hexToRgb (hex: string, alpha?: number): string {
  const h = hex.replace(/^#/, '')
  const i = parseInt(h, 16)
  const r = (i >> 16) & 255
  const g = (i >> 8) & 255
  const b = i & 255

  return `rgba(${r}, ${g}, ${b}, ${alpha ?? 1})`
}
