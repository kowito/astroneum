import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { getIndicatorClass, getSupportedIndicators } from '../engine/extension/indicator'
import measure from '../extension/measure'
import i18n, { loadLocale } from '../i18n'
import { MAIN_INDICATORS, SUB_INDICATORS } from '../widget/indicator-modal/data'
import { getParamConfigs, readFields } from '../widget/indicator-setting-modal/data'
import { createTimezoneSelectOptions, translateTimezone } from '../widget/timezone-modal/data'

describe('time zone dialog', () => {
  const winter = Date.UTC(2027, 0, 2)
  const summer = Date.UTC(2027, 6, 2)

  it('shows the offset of the day, with daylight saving time', () => {
    const show = (timezone: string): string[] => [winter, summer].map(at => translateTimezone(timezone, 'en-US', at))
    assert.deepEqual(show('Europe/London'), ['(UTC+0) London', '(UTC+1) London'])
    assert.deepEqual(show('America/Chicago'), ['(UTC-6) Chicago', '(UTC-5) Chicago'])
    assert.deepEqual(show('Australia/Sydney'), ['(UTC+11) Sydney', '(UTC+10) Sydney'])
    assert.deepEqual(show('Asia/Tokyo'), ['(UTC+9) Tokyo', '(UTC+9) Tokyo'])
    assert.deepEqual(show('Etc/UTC'), ['UTC', 'UTC'])
    assert.deepEqual(show('Asia/Kolkata'), ['Asia/Kolkata', 'Asia/Kolkata'])
  })

  it('has one offset in front of every city, in every language', async () => {
    for (const locale of ['en-US', 'ar-SA', 'zh-CN']) {
      await loadLocale(locale)
      const texts = createTimezoneSelectOptions(locale).map(({ text }) => String(text))
      assert.equal(texts.length, 18)
      assert.deepEqual(texts.slice(1).filter(text => !/^\(UTC[+-]\d+(:\d+)?\) [^(]+$/.test(text)), [], locale)
    }
  })
})

describe('indicator dialog', () => {
  it('offers every built-in indicator once in each list, and by a name', () => {
    const names = getSupportedIndicators()
    assert.deepEqual([...new Set([...MAIN_INDICATORS, ...SUB_INDICATORS])].sort(), [...names].sort())
    for (const list of [MAIN_INDICATORS, SUB_INDICATORS]) assert.equal(new Set(list).size, list.length)
    assert.deepEqual(names.filter(name => i18n(name.toLowerCase(), 'en-US') === name.toLowerCase()), [])
  })

  it('offers only indicators in units of the price for the pane of the candles', () => {
    for (const name of MAIN_INDICATORS) {
      const Indicator = getIndicatorClass(name)
      assert.ok(Indicator)
      assert.equal(new Indicator().series, 'price', name)
    }
  })
})

describe('indicator settings', () => {
  const style = (color: string): { color: string, show: boolean } => ({ color, show: true })

  it('has a field for every parameter of every built-in indicator, with its default', () => {
    for (const name of getSupportedIndicators()) {
      const Indicator = getIndicatorClass(name)
      assert.ok(Indicator)
      const calcParams = new Indicator().calcParams as number[]
      const configs = getParamConfigs(name, ['a value that is not a number'])
      if (configs.some(({ line }) => line)) {
        assert.ok(calcParams.length <= configs.length, name)
      } else {
        assert.deepEqual(configs.map(config => config.default), calcParams, name)
      }
      calcParams.forEach((value, i) => {
        assert.ok(value >= configs[i].min && Number(value.toFixed(configs[i].precision)) === value, `${name} ${i}`)
      })
    }
  })

  it('offers the numbers of other indicators, and leaves parameters alone that it has no fields for', () => {
    assert.deepEqual(getParamConfigs('MINE', [5, -0.5]).map(({ paramNameKey, default: value }) => [paramNameKey, value]), [['params_1', 5], ['params_2', -0.5]])
    assert.deepEqual(getParamConfigs('MINE', ['close', 5]), [])
    assert.deepEqual(readFields([], ['close', 5], []).calcParams, ['close', 5])
    assert.deepEqual(readFields(getParamConfigs('MA', []), [1, 2, 3, 4, 5, 6], []).calcParams, [1, 2, 3, 4, 5, 6])
  })

  it('goes back to the default of an empty field', () => {
    assert.deepEqual(readFields(getParamConfigs('BOLL', []), ['', 0.5], []).calcParams, [20, 0.5])
  })

  it('keeps the colors of lines when others are removed or added', () => {
    const configs = getParamConfigs('MA', [])
    const styles = ['a', 'b', 'c', 'd', 'e'].map(style)
    const removed = readFields(configs, [5, '', 30, 60], styles)
    assert.deepEqual(removed.calcParams, [5, 30, 60])
    assert.deepEqual(removed.lineStyles.slice(0, 3).map(({ color }) => color), ['a', 'c', 'd'])
    // The fourth field was never filled in, so the list has a hole there.
    const params: unknown[] = [5, 10, 30]
    params[4] = 99
    const added = readFields(configs, params, styles)
    assert.deepEqual(added.calcParams, [5, 10, 30, 99])
    assert.deepEqual(added.lineStyles.slice(0, 4).map(({ color }) => color), ['a', 'b', 'c', 'e'])
  })
})

describe('measure tool', () => {
  const label = (values: number[], coordinates: Array<{ x: number, y: number }>, bar = 10): { text: string, align: string } => {
    const chart = {
      getSymbol: () => ({ pricePrecision: 2 }),
      getBarSpace: () => ({ bar }),
      getLocale: () => 'en-US',
      getDecimalFold: () => ({ format: (text: string) => text }),
      getThousandsSeparator: () => ({ format: (text: string) => text })
    }
    type Params = Parameters<NonNullable<typeof measure.createPointFigures>>[0]
    const figures = measure.createPointFigures?.({ chart, overlay: { points: values.map(value => ({ value })) }, coordinates } as unknown as Params)
    return (figures as Array<{ attrs: { text: string, align: string } }>)[1].attrs
  }

  it('shows the difference in price, percent and bars, at any zoom', () => {
    assert.equal(label([200, 210], [{ x: 0, y: 50 }, { x: 70, y: 0 }]).text, '+10.00 (+5.00%)  Bars: 7')
    assert.equal(label([200, 210], [{ x: 0, y: 50 }, { x: 14, y: 0 }], 2).text, '+10.00 (+5.00%)  Bars: 7')
  })

  it('counts backwards, and never divides by zero', () => {
    const back = label([200, 150], [{ x: 70, y: 0 }, { x: 0, y: 50 }])
    assert.deepEqual([back.text, back.align], ['-50.00 (-25.00%)  Bars: -7', 'right'])
    assert.equal(label([0, 5], [{ x: 0, y: 0 }, { x: 0, y: 5 }]).text, '+5.00  Bars: 0')
  })
})
