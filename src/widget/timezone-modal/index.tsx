import { useMemo, useState } from 'react'

import { type Component } from '@/react-shared'

import { Modal, Select } from '@/component'
import type { SelectDataSourceItem } from '@/component'
import i18n from '@/i18n'

import { createTimezoneSelectOptions, translateTimezone } from './data'

export interface TimezoneModalProps {
  locale: string
  timezone: string
  onClose: () => void
  onConfirm: (timezone: string) => void
}

const TimezoneModal: Component<TimezoneModalProps> = props => {
  const [innerTimezone, setInnerTimezone] = useState(props.timezone)

  const timezoneOptions = useMemo(() => createTimezoneSelectOptions(props.locale), [props.locale])

  return (
    <Modal
      title={i18n('timezone', props.locale)}
      width={320}
      buttons={[
        {
          children: i18n('confirm', props.locale),
          onClick: () => {
            props.onConfirm(innerTimezone)
            props.onClose()
          }
        }
      ]}
      onClose={props.onClose}>
      <Select
        label={i18n('timezone', props.locale)}
        className="astroneum-select-inline"
        style={{ width: '100%' }}
        value={translateTimezone(innerTimezone, props.locale)}
        onSelected={(tz) => { setInnerTimezone((tz as SelectDataSourceItem).key) }}
        dataSource={timezoneOptions}/>
    </Modal>
  )
}

export default TimezoneModal