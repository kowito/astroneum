import { type Component } from '@/react-shared'

import { Modal, List, Checkbox } from '@/component'

import i18n from '@/i18n'
import type { IndicatorDef } from '@/types'

import { MAIN_INDICATORS, SUB_INDICATORS } from './data'

type OnIndicatorChange = (
  params: {
    name: string
    paneId: string
    added: boolean
  }
) => void

export interface IndicatorModalProps {
  locale: string
  mainIndicators: IndicatorDef[]
  subIndicators: Record<string, string>
  onMainIndicatorChange: OnIndicatorChange
  onSubIndicatorChange: OnIndicatorChange
  onClose: () => void
}

const IndicatorModal: Component<IndicatorModalProps> = props => {
  const row = (name: string, checked: boolean, change: () => void) => (
    <li
      key={name}
      className="row"
      role="checkbox"
      aria-checked={checked}
      tabIndex={0}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); change() } }}
      onClick={change}>
      <Checkbox checked={checked} label={i18n(name.toLowerCase(), props.locale)}/>
    </li>
  )

  return (
    <Modal
      title={i18n('indicator', props.locale)}
      width={400}
      onClose={props.onClose}>
      <List
        className="astroneum-indicator-modal-list">
        <li className="title">{i18n('main_indicator', props.locale)}</li>
        {
          MAIN_INDICATORS.map(name => {
            const checked = props.mainIndicators.some(i => i.name === name)
            return row(name, checked, () => { props.onMainIndicatorChange({ name, paneId: 'candle_pane', added: !checked }) })
          })
        }
        <li className="title">{i18n('sub_indicator', props.locale)}</li>
        {
          SUB_INDICATORS.map(name => {
            const checked = name in props.subIndicators
            return row(name, checked, () => { props.onSubIndicatorChange({ name, paneId: props.subIndicators[name] ?? '', added: !checked }) })
          })
        }
      </List>
    </Modal>
  )
}

export default IndicatorModal
