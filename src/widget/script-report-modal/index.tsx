import { useEffect, useState } from 'react'

import { type Component } from '@/react-shared'

import { Modal } from '@/component'
import i18n from '@/i18n'
import type { ScriptTile, StrategyReport, StrategyTrade, TradeStats } from '@/scripting/pine'

import { compact, dated, fixed } from './format'
import ScriptTileView from './ScriptTileView'
import SeriesChart from './SeriesChart'

export interface ScriptReportModalProps {
  locale: string
  title: string
  pricePrecision: number
  /** The results as they are now; they change while bars come in. */
  read: () => { report: StrategyReport | null, tiles: ScriptTile[] }
  onClose: () => void
}

type Tab = 'overview' | 'trades' | 'tiles'

const REFRESH = 1000
/** Rows of the list of trades; the newest come first. */
const MAX_TRADES = 500

const signed = (v: number, digits = 2): string => `${v > 0 ? '+' : ''}${fixed(v, digits)}`
const percent = (v: number | null): string => v === null ? '—' : `${fixed(v, 2)}%`
const number = (v: number | null): string => v === null ? '—' : fixed(v, 2)

/** What a strategy has earned, its trades, and the tables and charts that a script makes. */
const ScriptReportModal: Component<ScriptReportModalProps> = props => {
  const { locale } = props
  const [data, setData] = useState(props.read)
  const { report, tiles } = data
  const [tab, setTab] = useState<Tab>(report !== null ? 'overview' : 'tiles')
  const text = (key: Parameters<typeof i18n>[0]): string => i18n(key, locale)

  useEffect(() => {
    const timer = setInterval(() => { setData(props.read()) }, REFRESH)
    return () => { clearInterval(timer) }
  }, [])

  const tabs: Array<{ key: Tab, title: string }> = [
    ...(report !== null ? [{ key: 'overview' as const, title: text('script_overview') }, { key: 'trades' as const, title: `${text('script_trades')} (${report.all.trades})` }] : []),
    ...(tiles.length > 0 ? [{ key: 'tiles' as const, title: text('script_tiles') }] : [])
  ]

  const overview = (r: StrategyReport): React.ReactNode => {
    const figures: Array<[title: string, value: string, more?: string]> = [
      [text('script_net_profit'), signed(r.netProfit), `${signed(r.netProfitPercent)}%`],
      [text('script_max_drawdown'), fixed(r.maxDrawdown, 2), percent(r.maxDrawdownPercent)],
      [text('script_win_rate'), percent(r.all.winRate), `${r.all.wins} / ${r.all.trades}`],
      [text('script_profit_factor'), number(r.all.profitFactor)],
      [text('script_open_profit'), signed(r.openProfit)],
      [text('script_buy_hold'), r.buyAndHold === null ? '—' : signed(r.buyAndHold)],
      [text('script_commission'), fixed(r.all.commission, 2)],
      [text('script_sharpe'), number(r.sharpe)]
    ]
    const rows: Array<[title: string, read: (s: TradeStats) => string]> = [
      [text('script_trades'), s => String(s.trades)],
      [text('script_net_profit'), s => signed(s.netProfit)],
      [text('script_win_rate'), s => percent(s.winRate)],
      [text('script_profit_factor'), s => number(s.profitFactor)],
      [text('script_average_trade'), s => s.averageTrade === null ? '—' : signed(s.averageTrade)]
    ]
    return (
      <>
        <dl className="script-report-figures">
          {figures.map(([title, value, more]) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd>{value}{more !== undefined && <small>{more}</small>}</dd>
            </div>
          ))}
        </dl>
        <h4>{text('script_equity')}{r.currency !== '' ? `, ${r.currency}` : ''}</h4>
        <SeriesChart
          label={text('script_equity')}
          x={r.curve.map(p => p.time)}
          series={[{ title: text('script_equity'), color: 'var(--astroneum-primary-color)', width: 2, style: 'area', dash: 'solid', base: r.initialCapital, y: r.curve.map(p => p.equity) }]}
          formatX={t => dated(t, 'date')}
          formatY={v => Math.abs(v) >= 1e6 ? compact(v) : fixed(v, 0)}/>
        <div className="script-table">
          <table>
            <thead>
              <tr><th/><th scope="col">{text('script_all')}</th><th scope="col">{text('script_long')}</th><th scope="col">{text('script_short')}</th></tr>
            </thead>
            <tbody>
              {rows.map(([title, read]) => (
                <tr key={title}>
                  <th scope="row">{title}</th>
                  {[r.all, r.long, r.short].map((s, i) => <td key={i} data-number>{read(s)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    )
  }

  const trades = (r: StrategyReport): React.ReactNode => {
    const list: Array<StrategyTrade & { open: boolean }> = [
      ...r.trades.slice(-MAX_TRADES).map(t => ({ ...t, open: false })),
      ...r.openTrades.map(t => ({ ...t, open: true }))
    ].reverse()
    if (list.length === 0) return <p>{text('script_no_trades')}</p>
    const at = (price: number, time: number, name: string): React.ReactNode => (
      <td title={name}>{fixed(price, props.pricePrecision)}<small>{dated(time, 'datetime')}</small></td>
    )
    const count = r.trades.length + r.openTrades.length
    return (
      <div className="script-table">
        <table>
          <thead>
            <tr>
              <th scope="col">#</th><th/><th scope="col">{text('script_entry')}</th><th scope="col">{text('script_exit')}</th>
              <th scope="col">{text('script_quantity')}</th><th scope="col">{text('script_profit')}</th>
            </tr>
          </thead>
          <tbody>
            {list.map((t, i) => (
              <tr key={count - i}>
                <td>{count - i}</td>
                <td>{text(t.side > 0 ? 'script_long' : 'script_short')}</td>
                {at(t.entryPrice, t.entryTime, t.entryComment || t.entryId)}
                {t.open ? <td>—</td> : at(t.exitPrice, t.exitTime, t.exitComment || t.exitId)}
                <td data-number>{Number(t.qty.toPrecision(10))}</td>
                <td data-number>{signed(t.profit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  return (
    <Modal title={props.title} width={720} onClose={props.onClose}>
      <div className="astroneum-script-report">
        {tabs.length > 1 && (
          <div className="script-report-tabs" role="tablist">
            {tabs.map(({ key, title }) => (
              <button type="button" key={key} role="tab" aria-selected={tab === key} onClick={() => { setTab(key) }}>{title}</button>
            ))}
          </div>
        )}
        {tab === 'overview' && report !== null && overview(report)}
        {tab === 'trades' && report !== null && trades(report)}
        {tab === 'tiles' && tiles.map((tile, i) => <ScriptTileView key={i} tile={tile} pricePrecision={props.pricePrecision}/>)}
      </div>
    </Modal>
  )
}

export default ScriptReportModal
