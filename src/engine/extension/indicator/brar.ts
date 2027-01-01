import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Brar {
  br?: number
  ar?: number
}

/**
 * BRAR
 * 默认参数是26。
 * 公式N日BR=N日内（H－CY）之和除以N日内（CY－L）之和*100，
 * 其中，H为当日最高价，L为当日最低价，CY为前一交易日的收盘价，N为设定的时间参数。
 * N日AR=(N日内（H－O）之和除以N日内（O－L）之和)*100，
 * 其中，H为当日最高价，L为当日最低价，O为当日开盘价，N为设定的时间参数
 *
 */
const brar: IndicatorTemplate<Brar, number> = {
  name: 'BRAR',
  shortName: 'BRAR',
  calcParams: [26],
  figures: [
    { key: 'br', title: 'BR: ', type: 'line' },
    { key: 'ar', title: 'AR: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, params }) => {
    const n = params[0]
    const state = { hcy: 0, cyl: 0, ho: 0, ol: 0 }
    return {
      state,
      step: (bar, i, row) => {
        const { high, low, open } = bar
        const prevClose = (dataList[i - 1] ?? bar).close
        state.ho += (high - open)
        state.ol += (open - low)
        state.hcy += (high - prevClose)
        state.cyl += (prevClose - low)
        if (i < n - 1) return
        row.ar = state.ol !== 0 ? state.ho / state.ol * 100 : 0
        row.br = state.cyl !== 0 ? state.hcy / state.cyl * 100 : 0
        const ago = dataList[i - (n - 1)]
        const agoPreClose = (dataList[i - n] ?? ago).close
        state.hcy -= (ago.high - agoPreClose)
        state.cyl -= (agoPreClose - ago.low)
        state.ho -= (ago.high - ago.open)
        state.ol -= (ago.open - ago.low)
      }
    }
  })
}

export default brar
