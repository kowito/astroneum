import { useRef, useState } from 'react'

import { type Component } from '@/react-shared'

export interface ChartSeries {
  title: string
  color: string
  width: number
  /** `line`, `linebr`, `stepline`, `area`, `histogram`, `columns`, `circles` or `cross`. */
  style: string
  dash: 'solid' | 'dashed' | 'dotted'
  /** Where columns and areas start; null for zero. */
  base: number | null
  y: Array<number | null>
  colors?: Array<string | null>
}

export interface SeriesChartProps {
  /** What the chart shows, for screen readers. */
  label: string
  x: number[]
  series: ChartSeries[]
  formatX: (x: number) => string
  formatY: (y: number) => string
}

const WIDTH = 640
const HEIGHT = 220
const LEFT = 64
const RIGHT = 12
const TOP = 10
const BOTTOM = 24

/** Round numbers that span a range. */
function ticksOf (from: number, to: number, count: number): number[] {
  if (!(to > from)) return [from]
  const rough = (to - from) / count
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = [1, 2, 5, 10].map(m => m * power).find(s => s >= rough) ?? rough
  const ticks: number[] = []
  for (let v = Math.ceil(from / step) * step; v <= to + step * 1e-6; v += step) ticks.push(Number(v.toPrecision(12)))
  return ticks
}

const DASHES = { solid: undefined, dashed: '6 4', dotted: '2 3' }

/** Lines, areas and columns over a common x axis, with a readout of all of them under the pointer. */
const SeriesChart: Component<SeriesChartProps> = ({ label, x, series, formatX, formatY }) => {
  const ref = useRef<SVGSVGElement | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  if (x.length === 0) return null

  const fromBase = (s: ChartSeries): boolean => ['area', 'areabr', 'histogram', 'columns'].includes(s.style)
  let low = Infinity
  let high = -Infinity
  for (const s of series) {
    for (const v of s.y) if (v !== null) { low = Math.min(low, v); high = Math.max(high, v) }
    if (fromBase(s) && s.base !== null) { low = Math.min(low, s.base); high = Math.max(high, s.base) }
    if (fromBase(s) && s.base === null && s.style !== 'area') { low = Math.min(low, 0); high = Math.max(high, 0) }
  }
  if (low > high) low = high = 0
  const room = (high - low) * 0.06 || Math.abs(high) * 0.02 || 1
  low -= room
  high += room
  const first = x[0]
  const last = x[x.length - 1]
  const px = (v: number): number => last === first ? (LEFT + WIDTH - RIGHT) / 2 : LEFT + (v - first) / (last - first) * (WIDTH - LEFT - RIGHT)
  const py = (v: number): number => TOP + (high - v) / (high - low) * (HEIGHT - TOP - BOTTOM)
  const floor = (s: ChartSeries): number => py(Math.max(low, Math.min(high, s.base ?? 0)))

  const path = (s: ChartSeries): string => {
    let d = ''
    let open = false
    s.y.forEach((v, i) => {
      if (v === null) { if (s.style.endsWith('br')) open = false; return }
      const at = `${px(x[i]).toFixed(1)},${py(v).toFixed(1)}`
      d += !open ? `M${at}` : s.style.startsWith('stepline') ? `H${px(x[i]).toFixed(1)}V${py(v).toFixed(1)}` : `L${at}`
      open = true
    })
    return d
  }

  const draw = (s: ChartSeries, k: number): React.ReactNode => {
    const colorAt = (i: number): string => s.colors?.[i] ?? s.color
    if (s.style === 'columns' || s.style === 'histogram') {
      const w = s.style === 'histogram' ? Math.max(1, s.width) : Math.min(24, Math.max(1, (WIDTH - LEFT - RIGHT) / x.length - 2))
      return s.y.map((v, i) => v === null ? null : (
        <rect key={`${k}-${i}`} x={px(x[i]) - w / 2} y={Math.min(py(v), floor(s))} width={w} height={Math.max(1, Math.abs(floor(s) - py(v)))} fill={colorAt(i)}/>
      ))
    }
    if (s.style === 'circles' || s.style === 'cross') {
      return s.y.map((v, i) => v === null ? null : <circle key={`${k}-${i}`} cx={px(x[i])} cy={py(v)} r={Math.max(2, s.width)} fill={colorAt(i)}/>)
    }
    const d = path(s)
    const shown = s.y.reduce<number[]>((list, v, i) => { if (v !== null) list.push(i); return list }, [])
    return (
      <g key={k}>
        {s.style.startsWith('area') && shown.length > 1 && (
          <path d={`${d}V${floor(s)}H${px(x[shown[0]])}Z`} fill={s.color} fillOpacity={0.1}/>
        )}
        <path d={d} fill="none" stroke={s.color} strokeWidth={s.width} strokeDasharray={DASHES[s.dash]} strokeLinejoin="round" strokeLinecap="round"/>
      </g>
    )
  }

  const point = (clientX: number): void => {
    const box = ref.current?.getBoundingClientRect()
    if (box === undefined || box.width === 0) return
    const at = (clientX - box.left) / box.width * WIDTH
    let best = 0
    x.forEach((v, i) => { if (Math.abs(px(v) - at) < Math.abs(px(x[best]) - at)) best = i })
    setHover(best)
  }
  const step = (by: number): void => { setHover(i => Math.max(0, Math.min(x.length - 1, (i ?? x.length - 1) + by))) }

  const index = hover === null ? null : Math.min(hover, x.length - 1)
  // Labels stand at values that exist: no bar number 12.5.
  const labels = [...new Set([0, 0.25, 0.5, 0.75, 1].map(part => {
    const v = first + (last - first) * part
    return x.reduce((best, at) => Math.abs(at - v) < Math.abs(best - v) ? at : best, first)
  }))]

  return (
    <div className="script-chart">
      {series.length > 1 && (
        <div className="script-chart-legend">
          {series.map((s, k) => <span key={k}><i style={{ background: s.color }}/>{s.title}</span>)}
        </div>
      )}
      <svg
        ref={(el: SVGSVGElement | null) => { ref.current = el }}
        role="img"
        aria-label={label}
        tabIndex={0}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        onPointerMove={(e: React.PointerEvent) => { point(e.clientX) }}
        onPointerLeave={() => { setHover(null) }}
        onBlur={() => { setHover(null) }}
        onKeyDown={(e: React.KeyboardEvent) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          step(e.key === 'ArrowLeft' ? -1 : 1)
        }}>
        {ticksOf(low, high, 4).map(v => (
          <g key={v}>
            <line className="script-chart-grid" x1={LEFT} x2={WIDTH - RIGHT} y1={py(v)} y2={py(v)}/>
            <text x={LEFT - 8} y={py(v)} dy="0.32em" textAnchor="end">{formatY(v)}</text>
          </g>
        ))}
        {labels.map((v, i, all) => (
          <text key={i} x={px(v)} y={HEIGHT - 6} textAnchor={all.length === 1 ? 'middle' : i === 0 ? 'start' : i === all.length - 1 ? 'end' : 'middle'}>{formatX(v)}</text>
        ))}
        {series.map(draw)}
        {index !== null && (
          <>
            <line className="script-chart-cursor" x1={px(x[index])} x2={px(x[index])} y1={TOP} y2={HEIGHT - BOTTOM}/>
            {series.map((s, k) => {
              const v = s.y[index] ?? null
              return v === null ? null : <circle key={k} className="script-chart-dot" cx={px(x[index])} cy={py(v)} r={4} fill={s.colors?.[index] ?? s.color}/>
            })}
          </>
        )}
      </svg>
      {index !== null && (
        <div
          className="script-chart-readout"
          role="status"
          style={px(x[index]) < WIDTH / 2 ? { right: 12 } : { left: `${LEFT / WIDTH * 100}%` }}>
          {series.map((s, k) => {
            const v = s.y[index] ?? null
            return (
              <div key={k}>
                <i style={{ background: s.colors?.[index] ?? s.color }}/>
                <strong>{v === null ? '—' : formatY(v)}</strong>
                {series.length > 1 && <span>{s.title}</span>}
              </div>
            )
          })}
          <span>{formatX(x[index])}</span>
        </div>
      )}
    </div>
  )
}

export default SeriesChart
