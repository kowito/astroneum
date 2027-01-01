import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { formatBigNumber } from '../engine/common/utils/format'
import { binarySearchNearest } from '../engine/common/utils/number'
import { BUILTIN_LOCALES, hasLocale, load, loadLocale } from '../i18n'
import { useLoadedLocale } from '../i18n/useLoadedLocale'

describe('engine helpers', () => {
  it('shortens big numbers on both sides of zero', () => {
    assert.deepEqual([1000, 1500, -2500, 1_000_000, -3_200_000, 4_000_000_000].map(formatBigNumber), ['1K', '1.5K', '-2.5K', '1M', '-3.2M', '4B'])
  })

  it('searches an empty list', () => {
    assert.equal(binarySearchNearest<{ timestamp: number }>([], 'timestamp', 5), 0)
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
      const texts = Object.entries(locale)
      assert.deepEqual(texts.filter(([, text]) => text.trim() === ''), [], name)
      // Cities, abbreviations and a few words are the same in both languages, but not most texts.
      const same = texts.filter(([key, text]) => text === english[key as keyof typeof english])
      assert.ok(name === 'en-US' || same.length < 40, `${name}: ${same.length} texts are still English`)
    }
  })

  it('keeps the texts that the application registers while the built-in ones load', async () => {
    // A copy of the module in which the language has not been loaded yet.
    const { loadLocale: loadFresh, load: loadOwn } = await import(`../i18n/index.ts?fresh`) as typeof import('../i18n')
    const loading = loadFresh('vi-VN')
    loadOwn('vi-VN', { indicator: 'mine' })
    assert.deepEqual(await loading, { indicator: 'mine' })
    assert.deepEqual(await loadFresh('vi-VN'), { indicator: 'mine' })
  })
})
