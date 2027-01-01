import type Nullable from './Nullable'
import { isValid } from './utils/typeChecks'

/** `late`: these are tasks that the batch they belong to did not wait for. */
type TaskFinishedCallback = (late: boolean) => void

export type TaskPriority = 'data' | 'indicator' | 'overlay'
/**
 * How long a batch may take before its finished tasks are shown without the
 * others. Only an indicator that downloads something takes longer than this.
 */
const SLOW_BATCH_MS = 100

const PRIORITY_ORDER: Record<TaskPriority, number> = { data: 0, indicator: 1, overlay: 2 }

interface QueuedTasks {
  priority: TaskPriority
  tasks: Record<string, Promise<unknown>>
}

/**
 * Priority-aware async task serialiser.
 *
 * Data-load tasks (priority 'data') always run before indicator calculations
 * (priority 'indicator'), which run before overlay/drawing tasks (priority
 * 'overlay'). Within the same priority level, tasks execute in FIFO order.
 */
export default class TaskScheduler {
  private _holdingTasks: Nullable<QueuedTasks[]> = null
  private _running = false
  private readonly _callback: Nullable<TaskFinishedCallback>

  constructor(callback: TaskFinishedCallback) {
    this._callback = callback
  }

  add(tasks: Record<string, Promise<unknown>>, priority: TaskPriority = 'indicator'): void {
    const entry: QueuedTasks = { priority, tasks }
    if (!this._running) {
      void this._runBatch(entry)
    } else {
      if (isValid(this._holdingTasks)) {
        // Insert sorted by priority so higher-priority tasks run first
        const order = PRIORITY_ORDER[priority]
        let inserted = false
        for (let i = 0; i < this._holdingTasks.length; i++) {
          if (PRIORITY_ORDER[this._holdingTasks[i].priority] > order) {
            this._holdingTasks.splice(i, 0, entry)
            inserted = true
            break
          }
        }
        if (!inserted) this._holdingTasks.push(entry)
      } else {
        this._holdingTasks = [entry]
      }
    }
  }

  private async _runBatch(batch: QueuedTasks): Promise<void> {
    this._running = true
    const finished = Promise.all(Object.values(batch.tasks))
    let timer: ReturnType<typeof setTimeout> | undefined
    const slow = new Promise<true>(resolve => { timer = setTimeout(() => { resolve(true) }, SLOW_BATCH_MS) })
    try {
      if (await Promise.race([finished, slow]) === true) {
        void finished.finally(() => { this._callback?.(true) })
      }
    } finally {
      clearTimeout(timer)
      this._running = false
      this._callback?.(false)
      if (isValid(this._holdingTasks) && this._holdingTasks.length > 0) {
        const next = this._holdingTasks.shift()!
        void this._runBatch(next)
      } else {
        this._holdingTasks = null
      }
    }
  }

  clear(): void {
    this._holdingTasks = null
  }
}
