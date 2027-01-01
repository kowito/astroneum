import test from 'node:test'
import assert from 'node:assert/strict'

import { formatPercent, formatPrice, formatVolume } from '../i18n/format'

test('the number formats do not get mixed up', () => {
  // Twice: the second round uses the formatters that the first one made.
  for (let round = 0; round < 2; round++) {
    assert.equal(formatPrice(1234567.891, 'en-US'), '1,234,567.89')
    assert.equal(formatPrice(1234567.891, 'en-US', { precision: 0 }), '1,234,568')
    assert.equal(formatPrice(1234567.891, 'de-DE'), '1.234.567,89')
    assert.equal(formatPrice(1234567, 'en-US', { compact: true }), '1.2M')
    assert.equal(formatPrice(1234.5, 'en-US', { currency: 'USD' }), '$1,234.50')
    assert.equal(formatPrice(1234.5, 'en-US', { currency: 'EUR' }), '€1,234.50')
    assert.equal(formatPrice(1234.5, 'en-US', { currency: 'USD', precision: 0 }), '$1,235')
    assert.equal(formatVolume(1234567, 'en-US'), '1.23M')
    assert.equal(formatPercent(0.0523, 'en-US'), '5.23%')
    assert.equal(formatPercent(0.0523, 'en-US', 0), '5%')
    assert.equal(formatPrice(NaN, 'en-US'), 'NaN')
  }
})
