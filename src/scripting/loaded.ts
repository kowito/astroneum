import type { ScriptEngine } from './ScriptEngine'
import type { tooltipAt } from './pine'

/** What the chart needs from scripts that run on it. */
export interface LoadedScripts {
  engine: ScriptEngine
  tooltipAt: typeof tooltipAt
}

let loaded: LoadedScripts | null = null

/** The script engine calls this when it is first used. */
export function setLoadedScripts (scripts: LoadedScripts): void {
  loaded = scripts
}

/**
 * The script engine, or null when nothing has used it yet. There are no scripts
 * on a chart then, so the chart asks here instead of importing the engine: it is
 * a third of the code, and most pages never run a script.
 */
export const loadedScripts = (): LoadedScripts | null => loaded
