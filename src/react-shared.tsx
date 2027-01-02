/* eslint-disable @typescript-eslint/no-namespace */

import type React from 'react'
import type { ReactNode } from 'react'

export namespace JSX {
  export type Element = React.ReactNode
  export type CSSProperties = React.CSSProperties & Record<string, string | number | undefined>
}

export type ParentProps = { children?: ReactNode }
export type Component<P = Record<string, never>> = (props: P) => JSX.Element
export type ParentComponent<P = Record<string, never>> = (props: P & ParentProps) => JSX.Element
export type VoidComponent<P = Record<string, never>> = (props: P) => JSX.Element

export function resolveCompatKey(value: unknown, index: number): React.Key {
  if (typeof value === 'string' || typeof value === 'number') {
    return value
  }
  if (typeof value === 'object' && value !== null) {
    const candidate = (value as { key?: unknown; id?: unknown }).key ?? (value as { id?: unknown }).id
    if (typeof candidate === 'string' || typeof candidate === 'number') {
      return candidate
    }
  }
  return index
}
