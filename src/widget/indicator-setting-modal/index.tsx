import { useState } from 'react'

import { type Component } from '@/react-shared'

import { Modal, Input, Switch } from '@/component'

import i18n from '@/i18n'

import { getParamConfigs, readFields } from './data'
import type { LineStyleEntry } from '@/store/uiStore'

export interface IndicatorSettingModalProps {
  locale: string
  /** `lineNames` has an entry for each line that the indicator draws now. */
  params: { indicatorName: string, calcParams: unknown[], lineNames: string[], lineStyles: LineStyleEntry[] }
  onClose: () => void
  onConfirm: (calcParams: unknown[], lineStyles: LineStyleEntry[]) => void
}

const IndicatorSettingModal: Component<IndicatorSettingModalProps> = props => {
  const { indicatorName, lineNames } = props.params
  const [calcParams, setCalcParams] = useState<unknown[]>([...props.params.calcParams])
  const [lineStyles, setLineStyles] = useState<LineStyleEntry[]>(props.params.lineStyles)
  const [configs] = useState(() => getParamConfigs(indicatorName, props.params.calcParams))

  const hasLinePeriods = configs.some(({ line }) => line)

  const renderStyle = (index: number, label: string) => {
    const lineStyle = lineStyles[index]
    if (lineStyle === undefined) return null
    const change = (style: Partial<LineStyleEntry>): void => {
      setLineStyles(lineStyles.map((old, i) => i === index ? { ...old, ...style } : old))
    }
    return (
      <>
        <input
          type="color"
          aria-label={`${label}: ${i18n('color', props.locale)}`}
          className="astroneum-indicator-setting-modal-color"
          value={lineStyle.color}
          onInput={inputEvent => { change({ color: inputEvent.currentTarget.value }) }}/>
        <Switch
          label={`${label}: ${i18n('show', props.locale)}`}
          open={lineStyle.show}
          onChange={() => { change({ show: !lineStyle.show }) }}/>
      </>
    )
  }

  const lineHeader = (title: string) => (
    <div className="astroneum-indicator-setting-modal-header">
      <span>{title}</span>
      <span>{i18n('color', props.locale)}</span>
      <span>{i18n('show', props.locale)}</span>
    </div>
  )

  return (
    <Modal
      title={indicatorName}
      width={360}
      buttons={[
        {
          type: 'confirm',
          children: i18n('confirm', props.locale),
          onClick: () => {
            const fields = readFields(configs, calcParams, lineStyles)
            props.onConfirm(fields.calcParams, fields.lineStyles)
            props.onClose()
          }
        }
      ]}
      onClose={props.onClose}>
      <div className="astroneum-indicator-setting-modal-content">
        {hasLinePeriods && lineHeader(i18n('period', props.locale))}
        {configs.map((config, index) => {
          const label = i18n(config.paramNameKey, props.locale)
          return (
            <div key={index} className="astroneum-indicator-setting-modal-row">
              <span className="astroneum-indicator-setting-modal-label">{label}</span>
              <Input
                style={{ width: config.line ? '80px' : '180px' }}
                label={label}
                value={(calcParams[index] ?? '') as string | number}
                precision={config.precision}
                min={config.min}
                onChange={value => {
                  const next = [...calcParams]
                  next[index] = value
                  setCalcParams(next)
                }}/>
              {config.line && renderStyle(index, label)}
            </div>
          )
        })}
        {!hasLinePeriods && lineNames.length > 0 && (
          <>
            {lineHeader('')}
            {lineNames.map((name, index) => (
              <div key={index} className="astroneum-indicator-setting-modal-row">
                <span className="astroneum-indicator-setting-modal-label">{name}</span>
                {renderStyle(index, name)}
              </div>
            ))}
          </>
        )}
      </div>
    </Modal>
  )
}

export default IndicatorSettingModal
