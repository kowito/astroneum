import { useState } from 'react'

import { type Component } from '@/react-shared'

import { Modal, Button } from '@/component'
import i18n from '@/i18n'
import ScriptEngine from '@/scripting/ScriptEngine'

export interface ScriptEditorModalProps {
  locale: string
  /** The script to start with. */
  source?: string
  /** Called with every change, so the script can outlive the editor. */
  onSourceChange?: (source: string) => void
  /** Called with the compiled indicator name so caller can register + add it */
  onCompiled: (indicatorName: string) => void
  onClose: () => void
}

const PLACEHOLDER = `//@version=6
indicator("My EMA Cross", overlay=true)

fastLength = input.int(9, "Fast", minval=1)
slowLength = input.int(21, "Slow", minval=1)

fast = ta.ema(close, fastLength)
slow = ta.ema(close, slowLength)

plot(fast, "Fast", color.orange)
plot(slow, "Slow", color.blue, 2)
plotshape(ta.crossover(fast, slow), "Buy", shape.triangleup, location.belowbar, color.green, size=size.small)
plotshape(ta.crossunder(fast, slow), "Sell", shape.triangledown, location.abovebar, color.red, size=size.small)
`

const PINE_REFERENCE = `indicator(title, shorttitle, overlay, format, precision, …)
input.int / float / bool / string / source / color / timeframe / symbol / session / time(defval, title, …)

// Series: open high low close volume hl2 hlc3 ohlc4 time bar_index — close[1] is the bar before
var total = 0.0          // keeps its value from bar to bar
total := total + volume

plot  plotshape  plotchar  plotarrow  plotcandle  plotbar  hline  fill  bgcolor  barcolor
line.new  label.new  box.new  table.new  polyline.new  linefill.new

ta.*  math.*  str.*  color.*  array.*  map.*  matrix.*  timeframe.*  syminfo.*
request.security(symbol, timeframe, expression)

strategy(title, overlay, initial_capital, default_qty_type, default_qty_value, …)
strategy.entry(id, strategy.long, qty)  strategy.exit(id, from_entry, profit, loss, …)  strategy.close(id)

// Every version from v1 to v6 works. For import, the page has to provide the library:
// ScriptEngine.getInstance().addLibrary('user/library/1', source)`

const ScriptEditorModal: Component<ScriptEditorModalProps> = props => {
  const [source, setSource] = useState(props.source ?? PLACEHOLDER)
  const [error, setError] = useState('')
  const [compiled, setCompiled] = useState('')
  const [running, setRunning] = useState(false)

  function compile (): void {
    setError('')
    setCompiled('')
    setRunning(true)
    try {
      const engine = ScriptEngine.getInstance()
      const tpl = engine.compile(source)
      setCompiled(tpl.name)
      setRunning(false)
    } catch (e) {
      setError((e as Error).message)
      setRunning(false)
    }
  }

  function apply (): void {
    if (!compiled) return
    props.onCompiled(compiled)
    props.onClose()
  }

  return (
    <Modal
      title={i18n('script_editor', props.locale)}
      width={600}
      onClose={props.onClose}>
      <div className="astroneum-script-editor">
        <div className="script-editor-hint">
          {i18n('script_editor_hint', props.locale)}
        </div>

        <textarea
          className="script-editor-textarea"
          spellCheck={false}
          value={source}
          onInput={e => { setSource((e.target).value); props.onSourceChange?.((e.target).value); setCompiled(''); setError('') }}
          aria-label="Script source code"
          rows={18}/>

        {error && (
          <div className="script-editor-error" role="alert">
            {error}
          </div>
        )}

        {compiled && (
          <div className="script-editor-success" role="status">
            {i18n('script_compiled', props.locale)}: <strong>{compiled}</strong>
          </div>
        )}

        <div className="script-editor-actions">
          <Button onClick={compile} type="cancel">
            {running ? '…' : i18n('script_compile', props.locale)}
          </Button>
          <Button
            onClick={apply}
            type="confirm"
            className={compiled ? '' : 'script-apply-disabled'}>
            {i18n('script_apply', props.locale)}
          </Button>
        </div>

        <details className="script-editor-api-ref">
          <summary>{i18n('script_api_ref', props.locale)}</summary>
          <strong>Pine Script</strong>
          <pre className="script-api-code">{PINE_REFERENCE}</pre>
          <strong>JavaScript</strong>
          <pre className="script-api-code">{`study(name, { overlay?, precision? })
input(title, default)
plot(values[], { title?, color?, lineWidth? })

// Arrays — one value per bar (indexed from oldest → newest)
// Built-in series: open[], high[], low[], close[], volume[]

ta.sma(src, len)
ta.ema(src, len)
ta.rma(src, len)
ta.wma(src, len)
ta.rsi(src, len)
ta.highest(src, len)
ta.lowest(src, len)
ta.stdev(src, len)
ta.bbands(src, len, mult=2)  → { upper[], middle[], lower[] }
ta.macd(src, fast, slow, sig) → { macd[], signal[], histogram[] }
ta.cross(a, b)       → boolean[]
ta.crossover(a, b)   → boolean[]
ta.crossunder(a, b)  → boolean[]`}</pre>
        </details>
      </div>
    </Modal>
  )
}

export default ScriptEditorModal
