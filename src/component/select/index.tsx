import { useEffect, useId, useRef, useState } from 'react'

import { type Component, type JSX } from '@/react-shared'

export interface SelectDataSourceItem {
  key: string
  text: JSX.Element
}

export interface SelectProps {
  className?: string
  style?: JSX.CSSProperties
  /** What is chosen, for screen readers. */
  label?: string
  value?: JSX.Element
  dataSource?: SelectDataSourceItem[] | string[]
  onSelected?: (data: SelectDataSourceItem | string) => void
}

const Select: Component<SelectProps> = props => {
  const [open, setOpen] = useState(false)
  /** The option that the arrow keys have reached. */
  const [active, setActive] = useState(-1)
  const activeRef = useRef<HTMLLIElement | null>(null)
  const listId = useId()

  const options = (props.dataSource ?? []).map(data => (
    typeof data === 'string' ? { key: data, text: data as JSX.Element, data } : { key: data.key, text: data.text, data }
  ))

  useEffect(() => {
    if (open && active >= 0) activeRef.current?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  const show = (): void => {
    setActive(options.findIndex(({ text }) => text === props.value))
    setOpen(true)
  }

  const choose = (index: number): void => {
    const option = options[index]
    if (option !== undefined && option.text !== props.value) {
      props.onSelected?.(option.data)
    }
    setOpen(false)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    const last = options.length - 1
    const moves: Record<string, number> = {
      ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), Home: 0, End: last
    }
    if (!open) {
      if (!['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
      show()
    } else if (event.key in moves) {
      setActive(moves[event.key])
    } else if (event.key === 'Enter' || event.key === ' ') {
      choose(active)
    } else if (event.key === 'Escape') {
      setOpen(false)
    } else {
      return
    }
    // Also tells the dialog around the list that Escape was for the list.
    event.preventDefault()
  }

  return (
    <div
      role="combobox"
      aria-label={props.label}
      aria-haspopup="listbox"
      aria-expanded={open}
      aria-controls={listId}
      aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
      style={props.style}
      className={`astroneum-select ${props.className ?? ''} ${open ? 'astroneum-select-show' : ''}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onClick={() => { if (open) setOpen(false); else show() }}
      onBlur={() => { setOpen(false) }}>
      <div
        className="selector-container">
        <span className="value">{props.value}</span>
        <i className="arrow"/>
      </div>
      {
        options.length > 0 &&
        <div
          className="drop-down-container"
          // Browsers let Tab stop at boxes that scroll.
          tabIndex={-1}>
          <ul
            id={listId}
            role="listbox"
            aria-label={props.label}>
            {
              options.map(({ key, text }, index) => (
                <li
                  key={key}
                  ref={el => { if (index === active) activeRef.current = el }}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={text === props.value}
                  className={index === active ? 'active' : ''}
                  onClick={clickEvent => {
                    clickEvent.stopPropagation()
                    choose(index)
                  }}>
                  {text}
                </li>
              ))
            }
          </ul>
        </div>
      }
    </div>
  )
}

export default Select
