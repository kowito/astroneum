import { type Component, type JSX } from '@/react-shared'

export interface SwitchProps {
  className?: string
  style?: JSX.CSSProperties
  /** What it switches, for screen readers. */
  label?: string
  open: boolean
  onChange: () => void
}

const Switch: Component<SwitchProps> = props => {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.open}
      aria-label={props.label}
      style={props.style}
      className={`astroneum-switch ${props.open ? 'turn-on' : 'turn-off'} ${props.className ?? ''}`}
      onClick={props.onChange}>
      <i
        className="thumb"/>
    </button>
  )
}

export default Switch
