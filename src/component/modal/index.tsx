import { useEffect, useId, useRef } from 'react'

import { type ParentComponent, type ParentProps, type JSX } from '@/react-shared'

import Button, { type ButtonProps } from '../button'

export interface ModalProps extends ParentProps {
  width?: number
  title?: JSX.Element
  buttons?: ButtonProps[]
  onClose?: () => void
}

const Modal: ParentComponent<ModalProps> = (props) => {
  const titleId = `astroneum-modal-title-${useId()}`
  const cardRef = useRef<HTMLDivElement | null>(null)

  const onKeyDown = (keyboardEvent: KeyboardEvent): void => {
    if (keyboardEvent.key === 'Escape') {
      props.onClose?.()
      return
    }
    if (keyboardEvent.key === 'Tab' && cardRef.current) {
      const focusable = cardRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      )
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
    // Move focus into modal
    const btn = cardRef.current?.querySelector<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    btn?.focus()
  }, [])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      className="astroneum-modal modal is-active">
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
