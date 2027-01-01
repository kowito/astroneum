import type { CandleData } from '../common/Data'

import type { Indicator, IndicatorCalcCallback, IndicatorCalcContext, IndicatorFigure } from './Indicator'

/** What a formula carries from one bar to the next. Lists are copied with it, so keep them short. */
export type StepState = Record<string, number | boolean | number[]>

export interface StepRun<D, C> {
  dataList: CandleData[]
  /** The rows so far. The row of the current bar is the last one. */
  rows: D[]
  params: C[]
  figures: Array<IndicatorFigure<D>>
  context?: IndicatorCalcContext
}

export interface Stepper<D> {
  /**
   * Everything that `step` changes and reads again at a later bar. Lists with one
   * entry per bar don't belong here if `step` writes them by index: calculating a
   * bar again replaces its entry.
   */
  state: StepState
  /** Fills in the row of bar `i`. Bars come in order, but the newest one may come again. */
  step: (bar: CandleData, i: number, row: D) => void
  /** True when the bars from `first` on change what the formula does with earlier ones. */
  restart?: (first: number) => boolean
}

interface Run<D> {
  dataList: CandleData[]
  rows: D[]
  key: string
  stepper: Stepper<D>
  /** State before the newest bar. */
  saved: StepState
  firstTimestamp: number
  lastTimestamp: number
}

const copy = (value: StepState[string]): StepState[string] => Array.isArray(value) ? value.slice() : value

function save (state: StepState): StepState {
  const saved: StepState = {}
  for (const key in state) saved[key] = copy(state[key])
  return saved
}

function restore (state: StepState, saved: StepState): void {
  for (const key in saved) state[key] = copy(saved[key])
}

/** Calculates the bars from `first` to the end and keeps the state from before the newest one. */
function advance<D extends object> (run: Run<D>, first: number): D[] {
  const { dataList, rows, stepper: { state, step } } = run
  const last = dataList.length - 1
  for (let i = first; i <= last; i++) {
    if (i === last) run.saved = save(state)
    const row = {} as D
    rows[i] = row
    step(dataList[i], i, row)
  }
  run.lastTimestamp = dataList[last].timestamp
  return rows
}

/** The same bars, apart from new values of the newest one and bars that were added after it. */
function continues<D> (run: Run<D>, dataList: CandleData[], key: string): boolean {
  const count = run.rows.length
  return run.dataList === dataList &&
    run.key === key &&
    dataList.length >= count &&
    dataList[0].timestamp === run.firstTimestamp &&
    dataList[count - 1].timestamp === run.lastTimestamp &&
    run.stepper.restart?.(count) !== true
}

/**
 * Turns a formula that goes from bar to bar into the `calc` of an indicator. A
 * live tick then calculates the newest bar again instead of the whole series.
 *
 * `setup` runs once per full calculation and returns the step for one bar.
 */
export function stepByStep<D extends object, C = unknown, E = unknown> (
  setup: (run: StepRun<D, C>) => Stepper<D>
): IndicatorCalcCallback<D, C, E> {
  const runs = new WeakMap<Indicator<D, C, E>, Run<D>>()
  return (dataList, indicator, context) => {
    if (dataList.length === 0) {
      runs.delete(indicator)
      return []
    }
    const { calcParams = [], figures = [] } = indicator as Partial<typeof indicator>
    const key = JSON.stringify([calcParams, figures.map(figure => figure.key), context?.symbol?.timezone])
    const previous = runs.get(indicator)
    if (previous !== undefined && continues(previous, dataList, key)) {
      restore(previous.stepper.state, previous.saved)
      return advance(previous, previous.rows.length - 1)
    }
    const rows: D[] = []
    const stepper = setup({ dataList, rows, params: [...calcParams], figures, context })
    const run: Run<D> = { dataList, rows, key, stepper, saved: {}, firstTimestamp: dataList[0].timestamp, lastTimestamp: 0 }
    runs.set(indicator, run)
    return advance(run, 0)
  }
}
