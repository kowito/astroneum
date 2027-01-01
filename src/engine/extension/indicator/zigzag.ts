import type { IndicatorTemplate } from '../../component/Indicator'
import { stepByStep } from '../../component/stepByStep'

interface Zigzag {
  zigzag?: number
}

/**
 * ZZ - ZigZag
 *
 * Plots lines connecting significant highs and lows.
 * A pivot high/low is identified when price reverses by at least
 * the deviation percentage (default 5%) from the previous pivot.
 *
 * The indicator filters out minor price movements, showing only
 * meaningful trend changes.
 *
 * Default params: [5] (5% minimum deviation)
 */
const zigzag: IndicatorTemplate<Zigzag, number> = {
  name: 'ZZ',
  shortName: 'ZZ',
  series: 'price',
  calcParams: [5],
  precision: 2,
  shouldOhlc: true,
  figures: [
    { key: 'zigzag', title: 'ZZ: ', type: 'line' }
  ],
  calc: stepByStep(({ dataList, rows, params }) => {
    const deviationPct = params[0] / 100
    // `pivot` is the newest one (-1: none yet); `extreme` is the highest or lowest bar since.
    const state = { direction: 1, extreme: 0, extremeValue: 0, pivot: -1, pivotValue: 0 }
    // The newest bar can add pivots, and lose them again with its next tick.
    let drawnBy = -1
    let drawnFrom = 0
    let added = false

    const addPivot = (): void => {
      const { pivot, pivotValue, extreme, extremeValue } = state
      // A line figure only joins neighbouring bars, so the bars between two pivots need values too
      if (pivot >= 0) {
        for (let i = pivot + 1; i < extreme; i++) {
          rows[i].zigzag = pivotValue + (extremeValue - pivotValue) * (i - pivot) / (extreme - pivot)
        }
      }
      rows[extreme].zigzag = extremeValue
      state.pivot = extreme
      state.pivotValue = extremeValue
      added = true
    }

    const track = (i: number): void => {
      const { high, low } = dataList[i]
      if (state.direction === 1) {
        // Uptrend — track the highest high
        if (high >= state.extremeValue) {
          state.extreme = i
          state.extremeValue = high
        }
        // Check reversal: price drops significantly from the extreme high
        if ((state.extremeValue - low) / state.extremeValue >= deviationPct) {
          addPivot()
          // Flip to downtrend — start tracking lows from current bar
          state.direction = -1
          state.extreme = i
          state.extremeValue = low
        }
      } else {
        // Downtrend — track the lowest low
        if (low <= state.extremeValue) {
          state.extreme = i
          state.extremeValue = low
        }
        // Check reversal: price rises significantly from the extreme low
        if ((high - state.extremeValue) / state.extremeValue >= deviationPct) {
          addPivot()
          // Flip to uptrend — start tracking highs from current bar
          state.direction = 1
          state.extreme = i
          state.extremeValue = high
        }
      }
    }

    return {
      state,
      step: (_, i) => {
        if (drawnBy === i) {
          for (let j = drawnFrom; j < i; j++) delete rows[j].zigzag
          // Two pivots can be on the same bar
          if (state.pivot >= 0) rows[state.pivot].zigzag = state.pivotValue
        }
        if (i < 2) return
        const before = state.pivot
        added = false
        if (i === 2) {
          // Two closes give the first direction, and there are no pivots before the third bar
          state.direction = dataList[1].close > dataList[0].close ? 1 : -1
          state.extreme = 0
          state.extremeValue = state.direction === 1 ? dataList[0].high : dataList[0].low
          track(1)
        }
        track(i)
        drawnBy = added ? i : -1
        drawnFrom = before + 1
      }
    }
  })
}

export default zigzag
