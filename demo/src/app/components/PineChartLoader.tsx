'use client'

import dynamic from 'next/dynamic'

import LazyMount from '../docs/_components/LazyMount'

// The script engine and the chart's data load when the visitor scrolls here.
const PineChart = dynamic(async () => await import('./PineChart'), { ssr: false })

export default function PineChartLoader() {
  return (
    <LazyMount className="lp-pine-chart" height={440}>
      <PineChart />
    </LazyMount>
  )
}
