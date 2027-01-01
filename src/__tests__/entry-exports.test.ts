import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import drawingTools from '../extension'

/**
 * Bundlers leave out what an app doesn't use: package.json tells them that the entries
 * only export. Work done in an entry is left out as well, so the published package must
 * not depend on any. These tests read dist/, like ssr-smoke.test.ts.
 */

test('every drawing tool is there without the main entry', async () => {
  const { getSupportedOverlays } = await import('../engine')
  const supported = getSupportedOverlays()
  assert.equal(drawingTools.length, 20)
  assert.deepEqual(drawingTools.map(tool => tool.name).filter(name => !supported.includes(name)), [])
})

test('dist/index.js is nothing but a list of exports', () => {
  const code = readFileSync(new URL('../../dist/index.js', import.meta.url), 'utf8')
  const rest = code
    .replace(/^'use client';/, '')
    .replace(/(?:import|export)\s*(?:\*|\{[^}]*\})\s*(?:from\s*"[^"]+")?;?/g, '')
  assert.equal(rest.trim(), '', 'export what only the main entry has from src/entries/tools.ts instead')
})
