import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'astroneum-notes-'))
after(() => { rmSync(dir, { recursive: true, force: true }) })

const file = join(dir, 'CHANGELOG.md')
writeFileSync(file, `# Changelog

## [Unreleased]

## [2.1.0] — 2030-02-01

Intro that the page leaves out.

### Highlights

- **First.** A line that is
  wrapped in the file.
  - Nested, see [the guide](docs/guide.md).

### Upgrade notes (from 2.0.1)

Run this:

\`\`\`bash
npm install
  astroneum
\`\`\`

### Added

- Left out.

## [2.0.1] — 2030-01-02

### Fixed

- A fix, see [npm](https://www.npmjs.com/).

## [2.0.0] — 2030-01-01
`)

const notes = (...args: string[]) => spawnSync(process.execPath, ['scripts/release-notes.mjs', ...args], { encoding: 'utf8' })

test('a release page has the highlights and the upgrade notes', () => {
  const { status, stdout } = notes('2.1.0', file)
  assert.equal(status, 0)
  assert.ok(stdout.startsWith(`## Highlights

- **First.** A line that is wrapped in the file.
  - Nested, see [the guide](https://github.com/kowito/astroneum/blob/v2.1.0/docs/guide.md).

## Upgrade notes (from 2.0.1)

Run this:

\`\`\`bash
npm install
  astroneum
\`\`\`

## More
`), stdout)
  assert.doesNotMatch(stdout, /Left out|Intro/)
})

test('without highlights it has the whole section, and only that one', () => {
  const { status, stdout } = notes('2.0.1', file)
  assert.equal(status, 0)
  assert.ok(stdout.startsWith('## Fixed\n\n- A fix, see [npm](https://www.npmjs.com/).\n\n## More\n'), stdout)
})

test('a version without notes stops the release', () => {
  for (const version of ['2.0.0', '2.1', '3.0.0']) {
    const { status, stdout, stderr } = notes(version, file)
    assert.equal(status, 1, version)
    assert.equal(stdout, '')
    assert.match(stderr, /has no notes for/)
  }
})
