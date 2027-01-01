#!/usr/bin/env node
// Prints the text of a GitHub release page, taken from CHANGELOG.md.
//
//   node scripts/release-notes.mjs 0.6.0 [path/to/CHANGELOG.md]
//
// A section with "Highlights" gives those and its "Upgrade notes". Any other section
// is printed in full. Without a section for the version it fails, so that a release
// stops before anything is published.

import { readFileSync } from 'node:fs'

const [version, path = new URL('../CHANGELOG.md', import.meta.url)] = process.argv.slice(2)
if (!version) {
  console.error('usage: node scripts/release-notes.mjs <version> [changelog]')
  process.exit(2)
}
const repository = 'https://github.com/kowito/astroneum'

const lines = readFileSync(path, 'utf8').split(/\r?\n/)
const start = lines.findIndex(line => line.startsWith(`## [${version}]`))
const length = lines.slice(start + 1).findIndex(line => line.startsWith('## '))
const section = start < 0 ? [] : lines.slice(start + 1, length < 0 ? undefined : start + 1 + length)
if (!section.some(line => line.trim() !== '' && !line.startsWith('#'))) {
  console.error(`CHANGELOG.md has no notes for ${version}. Move the notes under "## [Unreleased]" to "## [${version}] — <date>" and merge that first.`)
  process.exit(1)
}

/** The "###" parts of the section. What comes before the first one has no title. */
const parts = [{ title: '', lines: [] }]
for (const line of section) {
  if (line.startsWith('### ')) parts.push({ title: line.slice(4), lines: [] })
  else parts[parts.length - 1].lines.push(line)
}
const short = parts.filter(part => /^(Highlights|Upgrade notes)/.test(part.title))
const chosen = short.some(part => part.title.startsWith('Highlights')) ? short : parts

/** A release page shows every line break, so wrapped lines are joined. Code blocks stay as they are. */
function unwrap (text) {
  const out = []
  let code = false
  let open = false // whether the next line can continue the last one
  for (const line of text) {
    const fence = /^\s*```/.test(line)
    const startsBlock = /^\s*([-*+] |\d+\. |#|\||>|<|---)/.test(line)
    if (open && !code && !fence && !startsBlock && line.trim() !== '') out[out.length - 1] += ` ${line.trim()}`
    else out.push(line.trimEnd())
    if (fence) code = !code
    open = !code && !fence && line.trim() !== '' && !/^\s*(#|\||---)/.test(line)
  }
  return out.join('\n').trim()
}

const notes = chosen
  .map(part => [part.title && `## ${part.title}`, unwrap(part.lines)].filter(Boolean).join('\n\n'))
  .filter(Boolean)
  .join('\n\n')
  // Links to files only work on the page with a full address.
  .replace(/\]\((?![a-z]+:|#)(?:\.\/)?/g, `](${repository}/blob/v${version}/`)

console.log(`${notes}

## More

- [Every change](${repository}/blob/v${version}/CHANGELOG.md)
- [Documentation](https://kowito.github.io/astroneum/docs/) and [live demo](https://kowito.github.io/astroneum/demo/)
- [Package on npm](https://www.npmjs.com/package/astroneum/v/${version})`)
