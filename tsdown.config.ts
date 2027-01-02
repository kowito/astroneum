import { globSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { transform } from 'esbuild'
import { defineConfig, type Rolldown } from 'tsdown'

// ASTRONEUM_MINIFY=0 keeps function names for profiling (scripts/render-bench.mjs --profile).
const minify = process.env.ASTRONEUM_MINIFY !== '0'

/**
 * TypeScript 7 writes no declarations for JSON files, and the public types use
 * the keys of src/i18n/en-US.json. This writes them for the language files,
 * which hold nothing but texts.
 */
const localeTypes: Rolldown.Plugin = {
  name: 'locale-types',
  load: {
    order: 'pre',
    filter: { id: /[\\/]i18n[\\/][^\\/]+\.json\.d\.ts$/ },
    handler(id) {
      const texts = JSON.parse(readFileSync(id.slice(0, -'.d.ts'.length), 'utf8')) as Record<string, string>
      const keys = Object.keys(texts).map(key => `  ${JSON.stringify(key)}: string;`)
      return `declare const texts: {\n${keys.join('\n')}\n};\nexport { texts as default };\n`
    },
  },
}

/** Writes the language files as one object each. As JSON modules, they would also export every text by its name. */
const compactLocales: Rolldown.Plugin = {
  name: 'compact-locales',
  load: {
    order: 'pre',
    filter: { id: /[\\/]i18n[\\/][^\\/]+\.json$/ },
    handler(id) {
      return { code: `export default ${JSON.stringify(JSON.parse(readFileSync(id, 'utf8')))}`, moduleType: 'js' }
    },
  },
}

/** Removes comments and indentation from programs written as texts, such as /* glsl *\/`…`, which minifiers leave as they are. */
const compactTexts: Rolldown.Plugin = {
  name: 'compact-texts',
  transform: {
    order: 'pre',
    filter: { code: /\/\* (glsl|wgsl|js) \*\/\s*`/ },
    handler(code) {
      return {
        code: code.replace(/\/\* (?:glsl|wgsl|js) \*\/\s*`[^`]*`/g, text => text.replace(/(^|[\s;,{}()])\/\/.*$/gm, '$1').replace(/[ \t]*\n\s*/g, '\n')),
        map: null,
      }
    },
  },
}

/** Names with an underscore that are part of the public types. */
const PUBLIC_NAMES = ['_source']

/**
 * Gives properties like `this._visibleRange` short names, which minifiers leave alone.
 * All files have to agree on them, so the names are chosen before the first one is
 * written, the most frequent ones first. `mangleProps` of Rolldown does the same for
 * builds that are one file.
 */
function shortNames(): Rolldown.Plugin {
  const PRIVATE = /^_[a-zA-Z]/
  const names: Record<string, string | false> = {}
  return {
    name: 'short-names',
    buildStart() {
      const counts = new Map<string, number>()
      for (const file of globSync('src/**/*.{ts,tsx}', { exclude: ['src/__tests__/**'] }).sort()) {
        for (const [name] of readFileSync(file, 'utf8').matchAll(/(?<![\w$])_[a-zA-Z]\w*/g)) counts.set(name, (counts.get(name) ?? 0) + 1)
      }
      const taken = new Set(counts.keys())
      let next = 0
      for (const name of [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || (a < b ? -1 : 1))) {
        let short: string
        do short = `_${(next++).toString(36)}`
        while (taken.has(short))
        names[name] = PUBLIC_NAMES.includes(name) ? false : short
      }
    },
    async renderChunk(code, chunk) {
      if (!chunk.fileName.endsWith('.js')) return null
      const result = await transform(code, { format: 'esm', target: 'esnext', mangleProps: PRIVATE, mangleCache: names })
      const unknown = Object.keys(result.mangleCache ?? {}).filter(name => !(name in names))
      if (unknown.length > 0) throw new Error(`No short name was chosen for ${unknown.join(', ')}`)
      return { code: result.code, map: null }
    },
  }
}

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/entries/replay.ts',
    'src/entries/multichart.ts',
    'src/entries/watchlist.ts',
    'src/entries/portfolio.ts',
    'src/entries/alerts.ts',
    'src/entries/script.ts',
    'src/entries/tools.ts',
    'src/entries/datafeeds/polygon.ts',
    'src/entries/datafeeds/crypto.ts',
    'src/entries/datafeeds/webtransport.ts',
  ],
  format: 'esm',
  platform: 'browser',
  target: 'esnext',
  outDir: 'dist',
  // `pnpm build` empties dist/ itself; in watch mode dist/astroneum.css must stay.
  clean: false,
  // `typescript` is version 6, for ESLint; the types come from version 7, like `pnpm typecheck`.
  dts: { generator: 'tsgo', tsgo: { moduleUrl: import.meta.resolve('@typescript/native') } },
  plugins: [localeTypes, compactLocales, ...(minify ? [compactTexts, shortNames()] : [])],
  minify,
  deps: { neverBundle: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'] },
  alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  loader: { '.svg': 'text', '.less': 'empty' },
  // tsconfig.json has its own JSX settings for type checking, so say that the
  // override is intended.
  inputOptions: { transform: { jsx: { runtime: 'automatic', importSource: 'react' } } },
  checks: { configurationFieldConflict: false },
  // Bundling drops 'use client', and Next.js needs it in every emitted file,
  // the subpath entries included.
  banner: { js: "'use client';" },
})
