import type { IndicatorDef } from '@/types'

import { useLatestState } from './useLatestState'

export function useIndicatorStore (init: { mainIndicators: IndicatorDef[] }) {
  const [mainIndicators, setMainIndicators] = useLatestState<IndicatorDef[]>([...init.mainIndicators])
  // Indicator id by name.
  const [subIndicators, setSubIndicators] = useLatestState<Record<string, string>>({})

  return {
    mainIndicators, setMainIndicators,
    subIndicators, setSubIndicators
  }
}

export type IndicatorStore = ReturnType<typeof useIndicatorStore>
