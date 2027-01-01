import type { LineAttrs } from '../extension/figure/line'

import View from './View'

export default class GridView extends View {
  /** Everything that drawImp() depends on, apart from the size of the canvas. */
  getContent (): string {
    const pane = this.getWidget().getPane()
    const chart = pane.getChart()
    return JSON.stringify([
      chart.getStyles().grid,
      pane.getAxisComponent().getTicks().map(tick => tick.coord),
      chart.getXAxisPane().getAxisComponent().getTicks().map(tick => tick.coord)
    ])
  }

  override drawImp (ctx: CanvasRenderingContext2D): void {
    const widget = this.getWidget()
    const pane = this.getWidget().getPane()
    const chart = pane.getChart()
    const bounding = widget.getBounding()

    const styles = chart.getStyles().grid
    const show = styles.show
    if (!show) return

    const horizontalStyles = styles.horizontal
    const verticalStyles = styles.vertical

    if (horizontalStyles.show) {
      const yAxis = pane.getAxisComponent()
      const attrs: LineAttrs[] = yAxis.getTicks().map(tick => ({
        coordinates: [
          { x: 0, y: tick.coord },
          { x: bounding.width, y: tick.coord }
        ]
      }))
      this.createFigure({
        name: 'line',
        attrs,
        styles: horizontalStyles
      })?.draw(ctx)
    }
    if (verticalStyles.show) {
      const xAxis = chart.getXAxisPane().getAxisComponent()
      const attrs: LineAttrs[] = xAxis.getTicks().map(tick => ({
        coordinates: [
          { x: tick.coord, y: 0 },
          { x: tick.coord, y: bounding.height }
        ]
      }))
      this.createFigure({
        name: 'line',
        attrs,
        styles: verticalStyles
      })?.draw(ctx)
    }
  }
}
