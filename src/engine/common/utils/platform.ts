export function isFF (): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  return window.navigator.userAgent.toLowerCase().includes('firefox')
}

export function isIOS (): boolean {
  if (typeof window === 'undefined') {
    return false
  }
  const { userAgent, maxTouchPoints } = window.navigator
  // iPads call themselves Macs, which have no touch screen.
  return /iPhone|iPad|iPod|iOS/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1)
}
