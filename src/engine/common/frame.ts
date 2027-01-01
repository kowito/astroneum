import { DEFAULT_REQUEST_ID, requestAnimationFrame } from './utils/compatible'

/**
 * One animation frame for all charts on the page. Each chart first works out its
 * layout and then draws the canvases that the layout changed. With a frame for each
 * of the two, everything would reach the screen one frame later.
 */

/** A chart, or anything else whose layout and drawing belong together. */
type Owner = object
type Run = () => void

interface Work {
  layout: Run | null
  draws: Set<Run>
  /** Draws that must not run in the frame in which they were asked for. */
  later: Set<Run>
}

/**
 * When the charts of a page take longer than this, the rest of them wait for the
 * next frame. What is left of the frame is for the browser and the rest of the page.
 */
const FRAME_BUDGET_MS = 8

const motions = new Set<Run>()
/** In the order of asking, so that a chart that had to wait comes before those that were drawn. */
const queue = new Map<Owner, Work>()
let inUse: Owner | null = null
let requestId = DEFAULT_REQUEST_ID

let errors: unknown[] = []

/** What goes wrong in one chart is reported at the end of the frame, when the others are done. */
function attempt (run: Run): void {
  try {
    run()
  } catch (error) {
    errors.push(error)
  }
}

function work (owner: Owner): Work {
  let entry = queue.get(owner)
  if (entry === undefined) {
    entry = { layout: null, draws: new Set(), later: new Set() }
    queue.set(owner, entry)
  }
  return entry
}

function schedule (): void {
  if (requestId === DEFAULT_REQUEST_ID) requestId = requestAnimationFrame(flush)
}

function flush (): void {
  // First, so that what is asked for from here on gets a frame.
  requestId = DEFAULT_REQUEST_ID
  const due = [...motions]
  motions.clear()
  due.forEach(attempt)

  const start = performance.now()
  const owners = [...queue.keys()]
  if (inUse !== null && queue.has(inUse)) owners.unshift(inUse)
  for (const [i, owner] of owners.entries()) {
    if (i > 0 && performance.now() - start > FRAME_BUDGET_MS) break
    const entry = queue.get(owner)
    // The chart in use is in the list twice.
    if (entry === undefined || (i > 0 && owner === inUse)) continue
    const { layout, later } = entry
    entry.layout = null
    entry.later = new Set()
    later.forEach(run => entry.draws.add(run))
    if (layout !== null) attempt(layout)
    // What the layout asked for is in here as well.
    const { draws } = entry
    entry.draws = new Set()
    draws.forEach(attempt)
    // Back to the end of the line, if there is more to do.
    queue.delete(owner)
    if (entry.layout !== null || entry.draws.size > 0 || entry.later.size > 0) queue.set(owner, entry)
  }
  if (queue.size > 0 || motions.size > 0) schedule()
  if (errors.length > 0) {
    const [first, ...others] = errors
    errors = []
    others.forEach(error => { console.error(error) })
    throw first
  }
}

/** Moves something in the next frame, before the charts are laid out and drawn. */
export function requestMotion (run: Run): void {
  motions.add(run)
  schedule()
}

export function cancelMotion (run: Run): void {
  motions.delete(run)
}

export function requestLayout (owner: Owner, run: Run): void {
  work(owner).layout = run
  schedule()
}

/**
 * Draws in the next frame, or still in this one when the layout of the owner asks
 * for it. Not with `later`: that always waits for the next frame.
 */
export function requestDraw (owner: Owner, run: Run, later = false): void {
  const entry = work(owner)
  if (later) entry.later.add(run)
  else entry.draws.add(run)
  schedule()
}

export function cancelDraw (owner: Owner, run: Run): void {
  const entry = queue.get(owner)
  entry?.draws.delete(run)
  entry?.later.delete(run)
}

/** The chart that somebody is using is never the one that waits. */
export function setInUse (owner: Owner): void {
  inUse = owner
}

/** Forgets a chart that is gone. */
export function forget (owner: Owner): void {
  queue.delete(owner)
  if (inUse === owner) inUse = null
}
