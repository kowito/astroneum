import type { AstroneumHandle, SerializedChartState } from '@/types'

type Overlays = SerializedChartState['overlays']

/**
 * UndoManager — tracks chart overlay mutations for undo and redo. The chart binds no keys for it.
 *
 * Every createOverlay / removeOverlay / overrideOverlay is recorded as a
 * snapshot of the full overlay list, starting with the overlays that are there
 * when the manager is created. Undo and redo restore the overlays and leave
 * the symbol, the period and the other settings as they are.
 *
 * Usage:
 *   const undo = new UndoManager(chart)
 *   chart.createOverlay(...)
 *   undo.record()           // call after every mutation
 *   undo.undo()             // Ctrl+Z
 *   undo.redo()             // Ctrl+Y
 */
export class UndoManager {
  private readonly _chart: AstroneumHandle
  /** Snapshots up to the current one, which is the last. */
  private _stack: Overlays[] = []
  private _redoStack: Overlays[] = []
  private readonly _maxDepth: number

  constructor(chart: AstroneumHandle, maxDepth = 50) {
    this._chart = chart
    this._maxDepth = maxDepth
    this.clear()
  }

  /** Record current overlay state. Call after every overlay mutation. */
  record(): void {
    const overlays = this._chart.serializeState().overlays
    if (JSON.stringify(overlays) === JSON.stringify(this._stack[this._stack.length - 1])) return

    this._stack.push(overlays)
    this._redoStack = []
    // One more than the depth: the oldest snapshot is the one to go back to.
    while (this._stack.length > this._maxDepth + 1) {
      this._stack.shift()
    }
  }

  /** Undo last mutation. Returns true if an undo was performed. */
  undo(): boolean {
    this.record() // a change that nobody recorded is the one to undo
    if (this._stack.length <= 1) return false
    this._redoStack.push(this._stack.pop()!)
    this._restore()
    return true
  }

  /** Redo last undone mutation. Returns true if a redo was performed. */
  redo(): boolean {
    this.record() // drops the redo history when something else was changed since
    const next = this._redoStack.pop()
    if (next === undefined) return false
    this._stack.push(next)
    this._restore()
    return true
  }

  /** Clear all undo/redo history. The current overlays are the new start. */
  clear(): void {
    this._stack = [this._chart.serializeState().overlays]
    this._redoStack = []
  }

  get canUndo(): boolean {
    return this._stack.length > 1
  }

  get canRedo(): boolean {
    return this._redoStack.length > 0
  }

  private _restore(): void {
    this._chart.loadState({ ...this._chart.serializeState(), overlays: this._stack[this._stack.length - 1] })
  }
}

export default UndoManager
