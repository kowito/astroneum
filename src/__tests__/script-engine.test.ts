import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getIndicatorClass } from '../engine/extension/indicator/index'
import type { CandleData } from '../types'
import ScriptEngine, { type CompiledIndicator } from '../scripting/ScriptEngine'

describe('ScriptEngine', () => {
  it('auto-registers compiled indicators', () => {
    const name = `UNIT_SCRIPT_PLUGIN_${Date.now()}`
    const engine = ScriptEngine.getInstance()
    const template: CompiledIndicator = engine.compile(`
      study('${name}', { overlay: true })
      plot(close, { title: 'Close' })
    `, name)

    assert.equal((template as unknown as { name: string }).name, name)
    assert.notEqual(getIndicatorClass(name), null)
  })

  const bars = (closes: number[]): CandleData[] =>
    closes.map((close, i) => ({ timestamp: i, open: close, high: close, low: close, close, volume: 1 }))
  /** Values of the script's first plot over the given closes. */
  const plotted = (body: string, closes: number[]): Array<number | null> => {
    const template = ScriptEngine.getInstance().compile(`study('UNIT_TA')\n${body}`)
    const rows = template.calc(bars(closes), template as never) as Array<Record<string, number | null>>
    return rows.map(row => row.plot1)
  }

  it('ta.rsi follows Wilder and keeps moving', () => {
    const closes = Array.from({ length: 100 }, (_, i) => i < 20 ? 100 + i : 120 - (i - 19))
    const values = plotted('plot(ta.rsi(close, 14))', closes)
    assert.equal(values[13], null)
    assert.equal(values[19], 100)
    assert.ok((values[99] ?? 100) < 1)
  })

  it('ta.sma waits for a full window of real values', () => {
    const values = plotted('const src = close.map((c, i) => i < 3 ? NaN : c)\nplot(ta.sma(src, 2))', [50, 50, 50, 50, 50, 50])
    assert.deepEqual(values, [null, null, null, null, 50, 50])
  })

  it('ta.crossover and ta.crossunder fire after the lines touch', () => {
    assert.deepEqual(plotted('plot(ta.crossover(close, close.map(() => 2)).map(Number))', [1, 2, 3]), [0, 0, 1])
    assert.deepEqual(plotted('plot(ta.crossunder(close, close.map(() => 2)).map(Number))', [3, 2, 1]), [0, 0, 1])
  })

  it('plot options reach the figure', () => {
    const template = ScriptEngine.getInstance().compile("study('UNIT_PLOT')\nplot(close, { color: '#ff0000', lineWidth: 3, visible: false })")
    assert.deepEqual(template.figures?.[0].styles?.({} as never), { color: '#ff0000', size: 3, show: false })
  })

  it('leaves the built-in prototypes writable and clean', () => {
    ScriptEngine.getInstance().compile("study('UNIT_PROTO')\nArray.prototype.leak = 1\nObject.prototype.toString = () => 'x'\nplot(close)")
    assert.equal(Object.isFrozen(Object.prototype), false)
    assert.equal(Object.isFrozen(Array.prototype), false)
    assert.equal('leak' in [], false)
    assert.equal(String({}), '[object Object]')
  })

  it('accepts scripts that index into their input or reuse a hidden name', () => {
    const closes = [1, 2, 3]
    assert.deepEqual(plotted('const top = close[close.length - 1].toFixed(0)\nplot(close.map(() => Number(top)))', closes), [3, 3, 3])
  })
})
