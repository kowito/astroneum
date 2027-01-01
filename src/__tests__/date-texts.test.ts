import test from 'node:test'
import assert from 'node:assert/strict'

import { formatTimestampByTemplate } from '../engine/common/utils/format'

const format = (timeZone: string): Intl.DateTimeFormat => new Intl.DateTimeFormat('en', {
  hour12: false, timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit'
})

test('dates keep apart the time zone, the template and the time', () => {
  const utc = format('UTC')
  const tokyo = format('Asia/Tokyo')
  const time = Date.UTC(2026, 0, 2, 20, 4, 5)
  for (let round = 0; round < 2; round++) {
    assert.equal(formatTimestampByTemplate(utc, time, 'YYYY-MM-DD HH:mm:ss'), '2026-01-02 20:04:05')
    assert.equal(formatTimestampByTemplate(tokyo, time, 'YYYY-MM-DD HH:mm:ss'), '2026-01-03 05:04:05')
    assert.equal(formatTimestampByTemplate(utc, time, 'HH:mm'), '20:04')
    assert.equal(formatTimestampByTemplate(utc, time + 60_000, 'HH:mm'), '20:05')
  }
})

test('a date seen before is not formatted again, and the memory for them has an end', () => {
  const utc = format('UTC')
  let formatted = 0
  const counting = Object.assign(Object.create(utc) as Intl.DateTimeFormat, {
    formatToParts: (date: Date) => { formatted++; return utc.formatToParts(date) }
  })
  for (let i = 0; i < 50; i++) formatTimestampByTemplate(counting, 0, 'MM-DD')
  assert.equal(formatted, 1)
  for (let i = 1; i <= 5000; i++) formatTimestampByTemplate(counting, i * 60_000, 'HH:mm')
  assert.equal(formatTimestampByTemplate(counting, 0, 'MM-DD'), '01-01')
  assert.equal(formatted, 5002)
})
