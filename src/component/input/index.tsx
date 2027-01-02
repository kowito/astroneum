import { useRef, useState } from 'react'

import { type JSX, type Component } from '@/react-shared'

export interface InputProps {
  className?: string
  style?: JSX.CSSProperties
  prefix?: JSX.Element
  suffix?: JSX.Element
  precision?: number
  min?: number
  max?: number
  placeholder?: string
  /** What the field is for, for screen readers. */
  label?: string
  value: string | number
  disabled?: boolean
  /** Takes the focus when the dialog around it opens. */
  autoFocus?: boolean
  onChange?: (value: string | number) => void
}

const Input: Component<InputProps> = p => {
  const props = { min: Number.MIN_SAFE_INTEGER, max: Number.MAX_SAFE_INTEGER, ...p }
  const inputRef = useRef<HTMLInputElement | null>(null)

  const [status, setStatus] = useState('normal')
  // The text being typed in a number field. "1." or a number below the minimum
  // is a step on the way to a valid value, so it has to stay visible.
  const [draft, setDraft] = useState<string | null>(null)

  const changeNumber = (text: string, precision: number): void => {
    const decimals = Math.max(0, Math.floor(precision))
    const pattern = new RegExp(`^${props.min < 0 ? '-?' : ''}\\d*${decimals > 0 ? `\\.?\\d{0,${decimals}}` : ''}$`)
    if (!pattern.test(text)) return
    setDraft(text)
    const value = Number(text)
    if (text === '') {
      props.onChange?.(text)
    } else if (value >= props.min && value <= props.max) {
      props.onChange?.(value)
    }
  }

  return (
    <div
      style={props.style}
      className={`astroneum-input ${props.prefix ? 'has-icons-left' : ''} ${props.suffix ? 'has-icons-right' : ''} ${props.className ?? ''}`}
      data-status={status}
      onClick={() => { inputRef.current?.focus() }}>
      <input
        ref={el => { inputRef.current = el }}
        className="input"
        data-autofocus={props.autoFocus ? '' : undefined}
        aria-label={props.label}
        placeholder={props.placeholder ?? ''}
        value={draft ?? props.value}
        onFocus={() => { setStatus('focus') }}
        onBlur={() => {
          setStatus('normal')
          setDraft(null)
        }}
        onChange={(changeEvent) => {
          const inputValue = (changeEvent.target).value
          if (props.precision !== undefined) {
            changeNumber(inputValue, props.precision)
          } else {
            props.onChange?.(inputValue)
          }
        }}/>
      {props.prefix && <span className="icon is-small is-left">{props.prefix}</span>}
      {props.suffix && <span className="icon is-small is-right">{props.suffix}</span>}
    </div>
  )
}

export default Input
