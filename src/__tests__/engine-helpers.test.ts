import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { colorToCss, parseColor } from '../engine/common/candleShaders'
import { isTransparent } from '../engine/common/utils/color'
import { formatBigNumber } from '../engine/common/utils/format'
import { binarySearchNearest } from '../engine/common/utils/number'
import { isIOS } from '../engine/common/utils/platform'
import { clone, merge } from '../engine/common/utils/typeChecks'
import type OverlayImp from '../engine/component/Overlay'
import { i18n as engineText } from '../engine/extension/i18n'
import { getOverlayClass } from '../engine/extension/overlay'
import CandleHighLowPriceView from '../engine/view/CandleHighLowPriceView'
import XAxisView from '../engine/view/XAxisView'
import YAxisView from '../engine/view/YAxisView'
import { BUILTIN_LOCALES, hasLocale, load, loadLocale } from '../i18n'
import { useLoadedLocale } from '../i18n/useLoadedLocale'

describe('engine helpers', () => {
  it('shortens big numbers on both sides of zero', () => {
    assert.deepEqual([1000, 1500, -2500, 1_000_000, -3_200_000, 4_000_000_000].map(formatBigNumber), ['1K', '1.5K', '-2.5K', '1M', '-3.2M', '4B'])
  })

  it('searches an empty list', () => {
    assert.equal(binarySearchNearest<{ timestamp: number }>([], 'timestamp', 5), 0)
  })

  it('recognises colors that cannot be seen', () => {
    const invisible = [
      'transparent', 'none', '#0000', '#12345600', 'rgba(0, 0, 0, 0)', 'rgba(1,2,3,0.0)', 'rgba(1, 2, 3, 0%)', 'rgb(0 0 0 / 0)',
      'hsla(360, 50%, 50%, 0)', 'hsl(10 50% 50% / .0)', 'oklch(0.5 0.1 200 / 0)'
    ]
    const visible = [
      '#000', '#000000', '#1230ff', '#00000001', 'rgb(1, 2, 0)', 'rgb(0 0 0)', 'rgba(0, 0, 0, 0.01)', 'rgba(0, 0, 0, 1)', 'rgb(0 0 0 / 0.5)',
      'rgb(0 0 0 / 10%)', 'hsl(0, 0%, 0%)', 'red'
    ]
    assert.deepEqual(invisible.filter(color => !isTransparent(color)), [])
    assert.deepEqual(visible.filter(isTransparent), [])
  })

  it('writes colors the way scripts read them', () => {
    assert.equal(colorToCss(parseColor('#15151780')), 'rgba(21, 21, 23, 0.502)')
    assert.equal(colorToCss(parseColor('rgb(21 21 23)')), 'rgba(21, 21, 23, 1)')
  })

  it('takes an iPad for one, although it says that it is a Mac', t => {
    const scope = globalThis as unknown as Record<string, unknown>
    t.after(() => { Reflect.deleteProperty(scope, 'window') })
    const isIOSWith = (userAgent: string, maxTouchPoints: number): boolean => {
      scope.window = { navigator: { userAgent, maxTouchPoints } }
      return isIOS()
    }
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15'
    assert.equal(isIOSWith(mac, 5), true)
    assert.equal(isIOSWith(mac, 0), false)
    assert.equal(isIOSWith('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)', 5), true)
  })

  it('has the texts of the engine for Brazilian Portuguese', () => {
    assert.equal(engineText('turnover', 'pt-BR'), engineText('turnover', 'pt-PT'))
    assert.notEqual(engineText('turnover', 'pt-BR'), engineText('turnover', 'en-US'))
  })
})

describe('merge and clone', () => {
  it('replaces lists of plain values, also by shorter ones', () => {
    const style = { dashedValue: [4, 4, 1, 1], size: 1 }
    merge(style, { dashedValue: [2] })
    assert.deepEqual(style, { dashedValue: [2], size: 1 })
  })

  it('changes single fields in lists of styles', () => {
    const styles = { lines: [{ color: 'red', size: 1 }, { color: 'blue', size: 1 }] }
    merge(styles, { lines: [{ color: 'green' }] })
    assert.deepEqual(styles.lines, [{ color: 'green', size: 1 }, { color: 'blue', size: 1 }])
  })

  it('replaces lists whose entries are complete', () => {
    const styles = { tooltip: { features: [{ id: 'a', size: 1 }, { id: 'b', size: 1 }] } }
    merge(styles, { tooltip: { features: [{ id: 'c' }] } })
    assert.deepEqual(styles.tooltip.features, [{ id: 'c' }])
    merge(styles, { tooltip: { features: [] } })
    assert.deepEqual(styles.tooltip.features, [])
  })

  it('leaves maps, dates and instances of classes as they are', () => {
    class Model { value = 1 }
    const source = { map: new Map([['a', 1]]), date: new Date(5), model: new Model(), list: [{ a: 1 }], none: null }
    const copy = clone(source)
    assert.equal(copy.map, source.map)
    assert.equal(copy.date, source.date)
    assert.equal(copy.model, source.model)
    assert.notEqual(copy.list[0], source.list[0])
    assert.deepEqual(copy, source)
    const target = { map: new Map([['b', 2]]) }
    merge(target, source)
    assert.equal(target.map, source.map)
  })

  it('does not reach the prototype of all objects', () => {
    merge({}, JSON.parse('{ "__proto__": { "polluted": true } }'))
    assert.equal(({} as Record<string, unknown>).polluted, undefined)
  })
})

describe('drawings', () => {
  const create = (name: string): OverlayImp => {
    const Overlay = getOverlayClass(name)
    assert.ok(Overlay)
    return new Overlay() as OverlayImp
  }

  it('go on after a double click on the first point, and end with one on a later point', () => {
    const overlay = create('parallelStraightLine')
    overlay.forceComplete()
    assert.equal(overlay.isStart(), true)
    for (const ended of [false, true]) {
      overlay.eventMoveForDrawing({ timestamp: 1, dataIndex: 1, value: 1 })
      overlay.nextStep()
      overlay.forceComplete()
      assert.equal(overlay.isDrawing(), !ended)
    }
  })

  // Charts that were saved before can have such drawings.
  it('can be moved when they have only one point', () => {
    for (const name of ['horizontalRayLine', 'horizontalSegment', 'verticalRayLine', 'verticalSegment']) {
      const overlay = create(name)
      overlay.override({ points: [{ timestamp: 1, value: 1 }], currentStep: -1 })
      assert.equal(overlay.isDrawing(), false)
      overlay.eventPressedPointMove({ timestamp: 2, dataIndex: 2, value: 3 }, 0)
      assert.deepEqual(overlay.points, [{ timestamp: 2, dataIndex: 2, value: 3 }], name)
    }
  })

  it('keep both ends of a horizontal or vertical line level', () => {
    const move = (name: string): unknown => {
      const overlay = create(name)
      overlay.override({ points: [{ timestamp: 1, value: 1 }, { timestamp: 5, value: 1 }] })
      overlay.eventPressedPointMove({ timestamp: 2, dataIndex: 2, value: 3 }, 0)
      return overlay.points.map(({ timestamp, value }) => [timestamp, value])
    }
    assert.deepEqual(move('horizontalSegment'), [[2, 3], [5, 3]])
    assert.deepEqual(move('verticalSegment'), [[2, 3], [2, 1]])
  })

  it('replace a list that they carry, and are drawn again when it changed inside', () => {
    const overlay = create('segment')
    overlay.override({ extendData: [{ a: 1 }, { b: 2 }] })
    overlay.override({ extendData: [{ c: 3 }] })
    assert.deepEqual(overlay.extendData, [{ c: 3 }])
    const levels = new Map([['a', 1]])
    overlay.override({ extendData: levels })
    levels.set('a', 2)
    overlay.override({ extendData: levels })
    assert.equal(overlay.extendData, levels)
    assert.equal(overlay.shouldUpdate().draw, true)
  })
})

describe('axis and price marks', () => {
  const bounding = { width: 60, height: 100 } as Parameters<XAxisView['createAxisLine']>[0]
  const withLine = (size: number): Parameters<XAxisView['createAxisLine']>[1] => (
    { axisLine: { size } } as Parameters<XAxisView['createAxisLine']>[1]
  )
  /** The pixels that drawLine() covers: it moves lines with an odd size by half a pixel. */
  const covered = (middle: number, size: number): number[] => {
    const at = middle + (size % 2) / 2
    return [at - size / 2, at + size / 2]
  }

  it('draw the whole axis line, however thick it is', () => {
    const yAxisView = (fromZero: boolean): YAxisView => new YAxisView(
      { getPane: () => ({ getAxisComponent: () => ({ isFromZero: () => fromZero }) }) } as unknown as ConstructorParameters<typeof YAxisView>[0]
    )
    const xAxisView = new XAxisView({} as ConstructorParameters<typeof XAxisView>[0])
    for (const size of [1, 2, 3, 4]) {
      assert.deepEqual(covered(xAxisView.createAxisLine(bounding, withLine(size)).coordinates[0].y, size), [0, size])
      assert.deepEqual(covered(yAxisView(true).createAxisLine(bounding, withLine(size)).coordinates[0].x, size), [0, size])
      assert.deepEqual(covered(yAxisView(false).createAxisLine(bounding, withLine(size)).coordinates[0].x, size), [60 - size, 60])
    }
  })

  it('write the highest and lowest price in the font that the styles ask for, without a shadow', () => {
    const mark = { show: true, color: '#123456', textOffset: 5, textSize: 9, textFamily: 'Mono', textWeight: '700' }
    const store = {
      getStyles: () => ({ candle: { priceMark: { show: true, high: mark, low: mark } } }),
      getVisibleRangeHighLowPrice: () => [{ price: 20, x: 10 }, { price: 10, x: 50 }],
      getSymbol: () => ({ pricePrecision: 1 }),
      getDecimalFold: () => ({ format: (text: string) => text }),
      getThousandsSeparator: () => ({ format: (text: string) => text })
    }
    const widget = {
      getPane: () => ({ getChart: () => ({ getChartStore: () => store }), getAxisComponent: () => ({ convertToPixel: (price: number) => 100 - price }) }),
      getBounding: () => bounding
    }
    const view = new CandleHighLowPriceView(widget as unknown as ConstructorParameters<typeof CandleHighLowPriceView>[0])
    Object.assign(view, { createFigure: () => null })
    const texts: unknown[] = []
    const ctx = { save: () => {}, restore: () => {}, fillText (this: Record<string, unknown>, text: string) { texts.push([text, this.font, this.shadowBlur]) } }
    view.drawImp(ctx as unknown as CanvasRenderingContext2D)
    assert.deepEqual(texts, [['20.0', '700 9px Mono', undefined], ['10.0', '700 9px Mono', undefined]])
  })
})

describe('loadLocale', () => {
  it('shows English until the texts of a language are there', async () => {
    const shown = (locale: string): string => renderToStaticMarkup(createElement(() => useLoadedLocale(locale)))
    assert.equal(hasLocale('ko-KR'), false)
    assert.equal(shown('ko-KR'), 'en-US')
    await loadLocale('ko-KR')
    assert.equal(shown('ko-KR'), 'ko-KR')
    assert.equal(shown('zz-ZZ'), 'en-US')
  })

  it('returns built-in, registered and unknown locales', async () => {
    assert.equal(typeof (await loadLocale('ja-JP'))?.indicator, 'string')
    load('xx-XX', { indicator: 'X' })
    assert.deepEqual(await loadLocale('xx-XX'), { indicator: 'X' })
    assert.equal(await loadLocale('yy-YY'), null)
  })

  it('has every text in every built-in locale', async () => {
    const english = await loadLocale('en-US')
    assert.ok(english)
    const keys = Object.keys(english).sort()
    for (const name of BUILTIN_LOCALES) {
      const locale = await loadLocale(name)
      assert.ok(locale)
      assert.deepEqual(Object.keys(locale).sort(), keys, name)
      const texts: Array<[string, string]> = Object.entries(locale)
      assert.deepEqual(texts.filter(([, text]) => text.trim() === ''), [], name)
      // Cities, abbreviations and a few words are the same in both languages, but not most texts.
      const same: unknown[] = texts.filter(([key, text]) => text === english[key as keyof typeof english])
      assert.ok(name === 'en-US' || same.length < 40, `${name}: ${same.length} texts are still English`)
    }
  })

  it('keeps the texts that the application registers while the built-in ones load', async () => {
    // A copy of the module in which the language has not been loaded yet.
    const copy: string = '../i18n/index.ts?fresh'
    const { loadLocale: loadFresh, load: loadOwn } = await import(copy) as typeof import('../i18n')
    const loading = loadFresh('vi-VN')
    loadOwn('vi-VN', { indicator: 'mine' })
    assert.deepEqual(await loading, { indicator: 'mine' })
    assert.deepEqual(await loadFresh('vi-VN'), { indicator: 'mine' })
  })
})
