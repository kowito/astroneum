import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import TaskScheduler from '../engine/common/TaskScheduler'

const wait = async (ms: number): Promise<void> => { await new Promise(resolve => { setTimeout(resolve, ms) }) }

describe('TaskScheduler', () => {
  it('reports a batch once when its tasks are quick', async () => {
    const calls: boolean[] = []
    new TaskScheduler(late => { calls.push(late) }).add({ a: Promise.resolve(), b: wait(5) })
    await wait(150)
    assert.deepEqual(calls, [false])
  })

  it('does not let a slow task hold up the others', async () => {
    const calls: boolean[] = []
    const scheduler = new TaskScheduler(late => { calls.push(late) })
    let finish: () => void = () => {}
    scheduler.add({ quick: Promise.resolve(), slow: new Promise<void>(resolve => { finish = resolve }) })
    scheduler.add({ next: Promise.resolve() })
    await wait(150)
    assert.deepEqual(calls, [false, false])
    finish()
    await wait(0)
    assert.deepEqual(calls, [false, false, true])
  })
})
