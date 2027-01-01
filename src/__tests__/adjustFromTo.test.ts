import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Period } from '../types'
import { adjustFromTo } from '../chart/chartDataLoader'

const secondPeriod: Period = { timespan: 'second', multiplier: 15, text: '15s' }
const minutePeriod: Period = { timespan: 'minute', multiplier: 1, text: '1m' }
const dayPeriod:    Period = { timespan: 'day',    multiplier: 1, text: '1D' }
const weekPeriod:   Period = { timespan: 'week',   multiplier: 1, text: '1W' }
const monthPeriod:  Period = { timespan: 'month',  multiplier: 1, text: '1M' }
const yearPeriod:   Period = { timespan: 'year',   multiplier: 1, text: '1Y' }

describe('adjustFromTo', () => {
  it('aligns minute periods to minute boundary', () => {
    // 2024-01-15 10:30:45 UTC
    const ts = Date.UTC(2024, 0, 15, 10, 30, 45)
    const [from, to] = adjustFromTo(minutePeriod, ts, 2)
    const expectedTo = Date.UTC(2024, 0, 15, 10, 30, 0)
    assert.equal(to, expectedTo)
    assert.equal(from, expectedTo - 2 * 60_000)
  })

  it('aligns second periods to the second', () => {
    const ts = Date.UTC(2024, 0, 15, 10, 30, 45, 250)
    assert.deepEqual(adjustFromTo(secondPeriod, ts, 4), [Date.UTC(2024, 0, 15, 10, 29, 45), Date.UTC(2024, 0, 15, 10, 30, 45)])
  })

  it('aligns day periods to day boundary', () => {
    const ts = Date.UTC(2024, 0, 15, 14, 22, 0)
    const [from, to] = adjustFromTo(dayPeriod, ts, 3)
    const expectedTo = Date.UTC(2024, 0, 15, 0, 0, 0)
    assert.equal(to, expectedTo)
    assert.equal(from, expectedTo - 3 * 86_400_000)
  })

  it('aligns week periods to Monday', () => {
    // 2024-01-17 is a Wednesday → Monday is 2024-01-15
    const ts = Date.UTC(2024, 0, 17, 12, 0, 0)
    const [_from, to] = adjustFromTo(weekPeriod, ts, 1)
    assert.equal(to, Date.UTC(2024, 0, 15))
  })

  it('aligns month periods to first of month', () => {
    const ts = Date.UTC(2024, 2, 15) // March 15
    const [from, to] = adjustFromTo(monthPeriod, ts, 2)
    assert.equal(to, Date.UTC(2024, 2, 1))
    assert.equal(from, Date.UTC(2024, 0, 1))
  })

  it('goes back over the turn of the year', () => {
    assert.equal(adjustFromTo(monthPeriod, Date.UTC(2024, 1, 15), 14)[0], Date.UTC(2022, 11, 1))
  })

  it('aligns year periods to Jan 1', () => {
    const ts = Date.UTC(2024, 5, 15)
    const [from, to] = adjustFromTo(yearPeriod, ts, 2)
    assert.equal(to, Date.UTC(2024, 0, 1))
    assert.equal(from, Date.UTC(2022, 0, 1))
  })
})
