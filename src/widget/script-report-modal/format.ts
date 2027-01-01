/** A number with thousands separators and a fixed number of decimals. */
export const fixed = (v: number, digits: number): string =>
  v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })

/** A large number in short: 1.23M. */
export const compact = (v: number): string =>
  v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 })

/** A point in time in UTC. */
export function dated (time: number, show: 'date' | 'time' | 'datetime'): string {
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return ''
  const text = date.toISOString()
  return show === 'date' ? text.slice(0, 10) : show === 'time' ? text.slice(11, 16) : `${text.slice(0, 10)} ${text.slice(11, 16)}`
}
