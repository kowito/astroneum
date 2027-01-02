import { useState } from 'react'

import { type Component } from '@/react-shared'

import type { ScriptTable, ScriptTile, TileFormat } from '@/scripting/pine'

import { compact, dated, fixed } from './format'
import SeriesChart from './SeriesChart'

export interface ScriptTileViewProps {
  tile: ScriptTile
  pricePrecision: number
}

function show (value: string | number | null, format: TileFormat | null, precision: number): string {
  if (value === null) return ''
  if (typeof value === 'string') return value
  switch (format) {
    case 'volume': return compact(value)
    case 'percent': return `${fixed(value, 2)}%`
    case 'date': return dated(value, 'date')
    case 'time': return dated(value, 'time')
    case 'datetime': return dated(value, 'datetime')
    case null: return String(Number(value.toPrecision(15)))
    default: return fixed(value, precision)
  }
}

const TableTile: Component<{ tile: ScriptTable, precision: number }> = ({ tile, precision }) => {
  const [sort, setSort] = useState<{ column: number, down: boolean } | null>(null)
  const { headers } = tile
  const shown = (_: unknown, column: number): boolean => headers.length === 0 || headers[column]?.shown
  const rows = tile.rows.slice()
  if (sort !== null) {
    const { column, down } = sort
    rows.sort((a, b) => {
      const l = a[column]?.value ?? null
      const r = b[column]?.value ?? null
      // Empty cells stay at the end.
      if (l === null || r === null) return l === r ? 0 : l === null ? 1 : -1
      const order = typeof l === 'number' && typeof r === 'number' ? l - r : String(l).localeCompare(String(r))
      return down ? -order : order
    })
  }
  return (
    <div className="script-table">
      <table data-grid={tile.grid}>
        {headers.length > 0 && (
          <thead>
            <tr>
              {headers.map((h, c) => !h.shown ? null : (
                <th key={c} scope="col" aria-sort={sort?.column !== c ? undefined : sort.down ? 'descending' : 'ascending'}>
                  {h.sortable
                    ? <button type="button" onClick={() => { setSort({ column: c, down: sort?.column === c && !sort.down }) }}>{h.title}<span aria-hidden="true">{sort?.column !== c ? ' ↕' : sort.down ? ' ↓' : ' ↑'}</span></button>
                    : h.title}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => !shown(cell, c) ? null : (
                <td
                  key={c}
                  title={cell?.tooltip ?? undefined}
                  data-number={typeof cell?.value === 'number'}
                  style={{ color: cell?.textColor ?? undefined, background: cell?.background ?? undefined }}>
                  {show(cell?.value ?? null, headers[c]?.format ?? null, precision)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A table or chart made by a script with `tile.table()` or `tile.chart()`. */
const ScriptTileView: Component<ScriptTileViewProps> = ({ tile, pricePrecision }) => (
  <section className="script-tile">
    {tile.title !== '' && <h4>{tile.title}</h4>}
    {tile.description !== '' && <p>{tile.description}</p>}
    {tile.kind === 'table'
      ? <TableTile tile={tile} precision={pricePrecision}/>
      : <SeriesChart
        label={tile.title}
        x={tile.x}
        series={tile.plots}
        formatX={v => show(v, tile.xFormat, 0)}
        formatY={v => show(v, tile.yFormat, tile.precision)}/>}
  </section>
)

export default ScriptTileView
