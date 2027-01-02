import { useEffect, useId, useRef, useState } from 'react'

import { type ParentComponent, type ParentProps, type JSX } from '@/react-shared'

import Button, { type ButtonProps } from '../button'

export interface ModalProps extends ParentProps {
  width?: number
  title?: JSX.Element
  buttons?: ButtonProps[]
  onClose?: () => void
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

const Modal: ParentComponent<ModalProps> = (props) => {
  const titleId = `astroneum-modal-title-${useId()}`
  const cardRef = useRef<HTMLDivElement | null>(null)
  /** What had the focus before the dialog opened, usually the button that opens it. */
  const [opener] = useState(() => typeof document === 'undefined' ? null : document.activeElement)

  const onKeyDown = (keyboardEvent: KeyboardEvent): void => {
    // The key was for something in the dialog, such as an open list.
    if (keyboardEvent.defaultPrevented) return
    if (keyboardEvent.key === 'Escape') {
      props.onClose?.()
      return
    }
    if (keyboardEvent.key === 'Tab' && cardRef.current) {
      const focusable = cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (keyboardEvent.shiftKey) {
        if (document.activeElement === first) { keyboardEvent.preventDefault(); last?.focus() }
      } else {
        if (document.activeElement === last) { keyboardEvent.preventDefault(); first?.focus() }
      }
    }
  }

  // Runs after every render, so that the handler calls the current `onClose`.
  useEffect(() => {
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  })

  useEffect(() => {
    const card = cardRef.current
    const first = card?.querySelector<HTMLElement>('[data-autofocus]') ?? card?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()
    return () => {
      // Unless the focus is somewhere else by now.
      const { activeElement, body } = document
      if (opener instanceof HTMLElement && (activeElement === null || activeElement === body)) opener.focus()
    }
  }, [opener])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="astroneum-modal modal"
      onKeyDown={(e: React.KeyboardEvent) => {
        // Enter in a text field would submit a form around the chart.
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement) e.preventDefault()
      }}>
      <div
        className="modal-background"
        onClick={props.onClose}/>
      <div
        ref={el => { cardRef.current = el }}
        style={{ width: `${props.width ?? 400}px` }}
        className="modal-card"
        // Buttons take the focus when they are clicked, not when they are pressed.
        // A list that loses the focus closes, which can move the button away first.
        onMouseDown={(e: React.MouseEvent) => { if ((e.target as HTMLElement).closest('button') !== null) e.preventDefault() }}
        onClick={(e: React.MouseEvent) => { (e.target as HTMLElement).closest('button')?.focus() }}>
        <header
          className="modal-card-head">
          <p id={titleId} className="modal-card-title">{props.title}</p>
          <button
            type="button"
            className="delete"
            aria-label="close"
            onClick={props.onClose}/>
        </header>
        <section
          className="modal-card-body">
          {props.children}
        </section>
        {
          (props.buttons && props.buttons.length > 0) && (
            <footer
              className="modal-card-foot">
              {
                props.buttons.map((button, index) => {
                  return (
                    <Button key={`modal-button-${index}`} {...button}>
                      {button.children}
                    </Button>
                  )
                })
              }
            </footer>
          )
        }
      </div>
    </div>
  )
}

export default Modal
