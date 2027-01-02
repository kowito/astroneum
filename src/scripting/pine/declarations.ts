/** Parameters of the calls that the compiler handles itself. */
import type { PlotOutput } from './runtime'

const PLOT_TAIL = 'display?, format?, precision?, force_overlay?, transp?'

/** Parameters of the plotting functions, and which of them vary from bar to bar. */
export const PLOTS: Record<PlotOutput['kind'], { params: string[], series: string[] }> = {
  plot: {
    params: ['series, title?, color?, linewidth?, style?, trackprice?, histbase?, offset?, join?, editable?, show_last?, display?, format?, precision?, force_overlay?, linestyle?, transp?'],
    series: ['series', 'color']
  },
  plotshape: {
    params: [`series, title?, style?, location?, color?, offset?, text?, textcolor?, editable?, size?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'color', 'textcolor']
  },
  plotchar: {
    params: [`series, title?, char?, location?, color?, offset?, text?, textcolor?, editable?, size?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'color', 'textcolor']
  },
  plotarrow: {
    params: [`series, title?, colorup?, colordown?, offset?, minheight?, maxheight?, editable?, show_last?, ${PLOT_TAIL}`],
    series: ['series', 'colorup', 'colordown']
  },
  plotcandle: {
    params: [`open, high, low, close, title?, color?, wickcolor?, editable?, show_last?, bordercolor?, ${PLOT_TAIL}`],
    series: ['open', 'high', 'low', 'close', 'color', 'wickcolor', 'bordercolor']
  },
  plotbar: {
    params: [`open, high, low, close, title?, color?, editable?, show_last?, ${PLOT_TAIL}`],
    series: ['open', 'high', 'low', 'close', 'color']
  },
  hline: { params: ['price, title?, color?, linestyle?, linewidth?, editable?, display?'], series: [] },
  bgcolor: { params: ['color, offset?, editable?, show_last?, title?, display?, force_overlay?, transp?'], series: ['color'] },
  barcolor: { params: ['color, offset?, editable?, show_last?, title?, display?, transp?'], series: ['color'] },
  fill: {
    params: [
      'plot1, plot2, color?, title?, editable?, show_last?, fillgaps?, display?, transp?',
      'hline1, hline2, color?, title?, editable?, fillgaps?, display?, transp?',
      'plot1, plot2, top_value, bottom_value, top_color, bottom_color, title?, display?, fillgaps?, editable?'
    ],
    series: ['color', 'top_value', 'bottom_value', 'top_color', 'bottom_color']
  }
}

const INPUT_TAIL = 'tooltip?, inline?, group?, confirm?, display?, active?'
const NUMBER_INPUT = [`defval, title?, minval?, maxval?, step?, ${INPUT_TAIL}`, `defval, title?, options?, ${INPUT_TAIL}`]
const CHOICE_INPUT = [`defval, title?, options?, ${INPUT_TAIL}`]
const PLAIN_INPUT = [`defval, title?, ${INPUT_TAIL}`]
export const INPUTS: Record<string, string[]> = {
  input: [`defval, title?, ${INPUT_TAIL.replace('confirm?, ', '')}`],
  'input.int': NUMBER_INPUT,
  'input.float': NUMBER_INPUT,
  'input.string': CHOICE_INPUT,
  'input.enum': CHOICE_INPUT,
  'input.timeframe': CHOICE_INPUT,
  'input.session': CHOICE_INPUT,
  'input.bool': PLAIN_INPUT,
  'input.source': PLAIN_INPUT,
  'input.color': PLAIN_INPUT,
  'input.symbol': PLAIN_INPUT,
  'input.price': PLAIN_INPUT,
  'input.time': PLAIN_INPUT,
  'input.text_area': ['defval, title?, tooltip?, group?, confirm?, display?, active?, inline?']
}

export const DECLARATIONS: Record<'indicator' | 'strategy' | 'library', string[]> = {
  indicator: ['title, shorttitle?, overlay?, format?, precision?, scale?, max_bars_back?, timeframe?, timeframe_gaps?, explicit_plot_zorder?, max_lines_count?, max_labels_count?, max_boxes_count?, calc_bars_count?, max_polylines_count?, dynamic_requests?, behind_chart?'],
  strategy: ['title, shorttitle?, overlay?, format?, precision?, scale?, pyramiding?, calc_on_order_fills?, calc_on_every_tick?, max_bars_back?, backtest_fill_limits_assumption?, default_qty_type?, default_qty_value?, initial_capital?, currency?, slippage?, commission_type?, commission_value?, process_orders_on_close?, close_entries_rule?, margin_long?, margin_short?, explicit_plot_zorder?, max_lines_count?, max_labels_count?, max_boxes_count?, calc_bars_count?, risk_free_rate?, use_bar_magnifier?, fill_orders_on_standard_ohlc?, max_polylines_count?, dynamic_requests?, behind_chart?, calc_on_every_history_tick?, close_by_id?'],
  library: ['title, overlay?, dynamic_requests?']
}

export const SECURITY = ['symbol, timeframe, expression, gaps?, lookahead?, ignore_invalid_symbol?, currency?, calc_bars_count?']
export const LOWER_TF = ['symbol, timeframe, expression, ignore_invalid_symbol?, currency?, ignore_invalid_timeframe?, calc_bars_count?']
export const SEED = ['source, symbol, expression, ignore_invalid_symbol?, calc_bars_count?']
export const ALERT = ['message, freq?']
export const ALERT_CONDITION = ['condition, title?, message?']
