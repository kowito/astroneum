import { fileURLToPath } from 'node:url'

import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/entries/replay.ts',
    'src/entries/multichart.ts',
    'src/entries/watchlist.ts',
    'src/entries/portfolio.ts',
    'src/entries/alerts.ts',
    'src/entries/script.ts',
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
  dts: true,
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
