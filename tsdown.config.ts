import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { defineConfig, type Rolldown } from 'tsdown'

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
  plugins: [localeTypes],
  // ASTRONEUM_MINIFY=0 keeps function names for profiling (scripts/render-bench.mjs --profile).
  minify: process.env.ASTRONEUM_MINIFY !== '0',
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
