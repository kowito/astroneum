import { useCallback, useRef, useState } from 'react'

/**
 * State with a getter that returns the new value right after the setter, and not
 * only after the next render: a caller of the chart handle may set a symbol and
 * read it back in the same task.
 */
export function useLatestState<T> (init: T): [get: () => T, set: (value: T) => void] {
  const [value, setValue] = useState<T>(() => init)
  const valueRef = useRef(value)
  const get = useCallback(() => valueRef.current, [])
  const set = useCallback((next: T) => {
    valueRef.current = next
    setValue(() => next)
  }, [])
  return [get, set]
}
