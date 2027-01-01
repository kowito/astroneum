import { useEffect, useState } from 'react'

import { type Component } from '@/react-shared'

import { Loading } from '@/component'

/**
 * A dialog whose code loads when it is first opened. When that fails, for
 * example without a connection, the dialog closes and the next try loads it again.
 * (`React.lazy` would keep the error and take the chart down with it.)
 */
export function lazyDialog<P extends { onClose: () => void }> (load: () => Promise<{ default: Component<P> }>): Component<P> {
  let Dialog: Component<P> | null = null

  return function LazyDialog (props: P) {
    const [, setReady] = useState(Dialog !== null)

    useEffect(() => {
      if (Dialog !== null) return
      let closed = false
      load().then(
        module => {
          Dialog = module.default
          if (!closed) setReady(true)
        },
        (error: unknown) => {
          console.error('[Astroneum] could not load the dialog:', error)
          if (!closed) props.onClose()
        }
      )
      return () => { closed = true }
    }, [])

    return Dialog === null ? <Loading /> : <Dialog {...props} />
  }
}
