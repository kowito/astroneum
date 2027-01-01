import { useState } from 'react'

import { type Component } from '@/react-shared'

import { Modal, Input, Select, Switch } from '@/component'

import i18n from '@/i18n'
import type { PineInput } from '@/scripting/pine'
import { SOURCES } from '@/scripting/pine/sources'

export type ScriptInputValue = number | string | boolean

export interface ScriptSettingModalProps {
  locale: string
  title: string
  inputs: PineInput[]
  /** In the order of `inputs`. */
  values: ScriptInputValue[]
  /** The inputs as they are with other values, when one can turn off another. */
  describe?: (values: ScriptInputValue[]) => PineInput[]
  onClose: () => void
  onConfirm: (values: ScriptInputValue[]) => void
}

/** What the user typed as a value the script accepts. */
function toValue (input: PineInput, entered: ScriptInputValue): ScriptInputValue {
  if (input.type !== 'int' && input.type !== 'float' && input.type !== 'price') return entered
  const number = Number(entered)
  if (String(entered).trim() === '' || !Number.isFinite(number)) return input.defval
  const clamped = Math.min(input.maxval ?? Infinity, Math.max(input.minval ?? -Infinity, number))
  return input.type === 'int' ? Math.trunc(clamped) : clamped
}

const MINUTE = 60_000

/** Neighbouring inputs with the same `inline` text share a line. */
function linesOf (inputs: PineInput[]): number[][] {
  const lines: number[][] = []
  inputs.forEach((input, i) => {
    const before = inputs[i - 1] as PineInput | undefined
    if (input.inline !== undefined && before?.inline === input.inline && before.group === input.group) lines[lines.length - 1].push(i)
    else lines.push([i])
  })
  return lines
}

const ScriptSettingModal: Component<ScriptSettingModalProps> = props => {
  const [values, setValues] = useState<ScriptInputValue[]>(() => props.inputs.map((input, i) => props.values[i] ?? input.defval))

  const described = props.describe?.(props.inputs.map((input, i) => toValue(input, values[i]))) ?? props.inputs

  const field = (input: PineInput, value: ScriptInputValue, change: (value: ScriptInputValue) => void): React.ReactNode => {
    const options = input.type === 'source' ? SOURCES : input.options
    if (options !== undefined) {
      return (
        <Select
          className="astroneum-select-inline script-setting-field"
          value={String(value)}
          dataSource={options.map(option => ({ key: String(option), text: String(option) }))}
          onSelected={item => { change(options.find(option => String(option) === (item as { key: string }).key) ?? value) }}/>
      )
    }
    switch (input.type) {
      case 'bool':
        return <Switch open={value === true} onChange={() => { change(value !== true) }}/>
      case 'color': {
        const color = String(value)
        return (
          <input
            type="color"
            aria-label={input.title}
            value={color.slice(0, 7)}
            // The picker has no opacity; the one the script chose stays.
            onInput={e => { change(e.currentTarget.value.toUpperCase() + color.slice(7)) }}/>
        )
      }
      case 'time':
        return (
          <input
            type="datetime-local"
            className="input is-small script-setting-field"
            aria-label={`${input.title} (UTC)`}
            value={new Date(Number(value)).toISOString().slice(0, 16)}
            onInput={e => {
              const time = Date.parse(`${e.currentTarget.value}Z`)
              if (!Number.isNaN(time)) change(time + Number(value) % MINUTE)
            }}/>
        )
      case 'text_area':
        return (
          <textarea
            className="script-setting-field"
            aria-label={input.title}
            rows={3}
            value={String(value)}
            onInput={e => { change(e.currentTarget.value) }}/>
        )
      default:
        return <Input className="script-setting-field" value={value as string | number} onChange={change}/>
    }
  }

  return (
    <Modal
      title={props.title}
      width={400}
      buttons={[
        {
          type: 'confirm',
          children: i18n('confirm', props.locale),
          onClick: () => {
            props.onConfirm(props.inputs.map((input, i) => toValue(input, values[i])))
            props.onClose()
          }
        }
      ]}
      onClose={props.onClose}>
      <div className="astroneum-script-setting">
        {props.inputs.length === 0 && <p>{i18n('script_no_inputs', props.locale)}</p>}
        {linesOf(props.inputs).map(line => {
          const { group } = props.inputs[line[0]]
          return (
            <div key={line[0]}>
              {group !== undefined && group !== props.inputs[line[0] - 1]?.group && (
                <div className="script-setting-group">{group}</div>
              )}
              <div className={line.length > 1 ? 'script-setting-line' : undefined}>
                {line.map(i => (
                  <div key={i} className="script-setting-row" title={props.inputs[i].tooltip} data-inactive={described[i]?.active === false ? true : undefined}>
                    <span>{props.inputs[i].title}</span>
                    {field(props.inputs[i], values[i], value => { setValues(current => current.map((v, k) => k === i ? value : v)) })}
                  </div>
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </Modal>
  )
}

export default ScriptSettingModal
