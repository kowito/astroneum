/** Lists whose entries are complete, so that a new list takes the place of the old one. */
const WHOLE_LISTS = new Set(['features', 'template', 'extendTexts'])

/** Objects like `{}`, but not lists, maps, dates and instances of classes. */
function isPlainObject (value: unknown): value is object {
  if (!isObject(value)) return false
  const prototype = Object.getPrototypeOf(value) as unknown
  return prototype === null || Object.getPrototypeOf(prototype) === null
}

/**
 * Writes the fields of `source` into `target`, also those of objects inside them.
 * Lists of objects, such as the line styles of indicators, are merged entry by
 * entry, so that `[{ color }]` changes only the first color. Other lists are replaced.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- ignore
export function merge (target: any, source: any): void {
  if (!isObject(target) || !isObject(source)) {
    return
  }
  for (const key of Object.keys(source)) {
    // Styles can come from storage, and this name would change every object.
    if (key === '__proto__') continue
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- ignore
    const targetProp = (target as any)[key]
    // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- ignore
    const sourceProp = (source as any)[key]
    const into = isArray(sourceProp)
      ? isArray(targetProp) && !WHOLE_LISTS.has(key) && (sourceProp.some(isObject) || targetProp.some(isObject))
      : isPlainObject(sourceProp) && isObject(targetProp)
    if (into) {
      merge(targetProp, sourceProp)
    } else {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- ignore
      (target as any)[key] = clone(sourceProp)
    }
  }
}

/** A copy of lists and plain objects, at every level. Anything else is passed on as it is. */
export function clone<T> (target: T): T {
  if (isArray(target)) {
    return target.map(clone) as T
  }
  if (!isPlainObject(target)) {
    return target
  }
  return Object.fromEntries(Object.entries(target).map(([key, value]) => [key, clone(value)])) as T
}

export function isArray<T = unknown> (value: unknown): value is T[] {
  return Object.prototype.toString.call(value) === '[object Array]'
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- ignore
export function isFunction<T = (...args: unknown[]) => unknown> (value: unknown): value is T {
  return typeof value === 'function'
}

export function isObject (value: unknown): value is object {
  return (typeof value === 'object') && isValid(value)
}

export function isNumber (value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isValid<T> (value: T | null | undefined): value is T {
  return value !== null && value !== undefined
}

export function isBoolean (value: unknown): value is boolean {
  return typeof value === 'boolean'
}

export function isString (value: unknown): value is string {
  return typeof value === 'string'
}
