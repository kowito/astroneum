import { useEffect, useRef, useState } from 'react'

import { type Component } from '@/react-shared'

import { type SymbolInfo, type Period } from '@/types'

import i18n from '@/i18n'

export interface PeriodBarProps {
  locale: string
  spread: boolean
  symbol: SymbolInfo
  period: Period
  periods: Period[]
  onMenuClick: () => void
  onSymbolClick: () => void
  onPeriodChange: (period: Period) => void
  onIndicatorClick: () => void
  onTimezoneClick: () => void
  onSettingClick: () => void
  onScreenshotClick: () => void
  onAlertClick?: () => void
  onScriptClick?: () => void
}

const fullscreenEvents = ['fullscreenchange', 'mozfullscreenchange', 'webkitfullscreenchange', 'msfullscreenchange'] as const

function enterFullScreen (el: HTMLElement) {
  // @ts-expect-error vendor-prefixed fullscreen API
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const requestFullscreenFn = el.requestFullscreen ?? el.webkitRequestFullscreen ?? el.mozRequestFullScreen ?? el.msRequestFullscreen
  void (requestFullscreenFn as (() => Promise<void>) | undefined)?.call(el)
}

function exitFullScreen () {
  // @ts-expect-error vendor-prefixed fullscreen API
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const exitFullscreenFn = document.exitFullscreen ?? document.msExitFullscreen ?? document.mozCancelFullScreen ?? document.webkitExitFullscreen
  void (exitFullscreenFn as (() => Promise<void>) | undefined)?.call(document)
}

function getFullScreenElement (): Element | null {
  const vendorDocument = document as Document & Partial<Record<'webkitFullscreenElement' | 'mozFullScreenElement' | 'msFullscreenElement', Element | null>>
  return document.fullscreenElement ?? vendorDocument.webkitFullscreenElement ??
    vendorDocument.mozFullScreenElement ?? vendorDocument.msFullscreenElement ?? null
}

function periodsEqual (a: Period, b: Period): boolean {
  return a.multiplier === b.multiplier && a.timespan === b.timespan
}

const PeriodBar: Component<PeriodBarProps> = props => {
  const ref = useRef<HTMLDivElement | null>(null)

  const [fullScreen, setFullScreen] = useState(false)

  const fullScreenChange = (): void => {
    // The page may also show something else in full screen, or an element around the chart.
    const element = getFullScreenElement()
    setFullScreen(element !== null && element === ref.current?.parentElement)
  }

  useEffect(() => {
    fullscreenEvents.forEach(e => document.addEventListener(e, fullScreenChange))

    return () => {
      fullscreenEvents.forEach(e => document.removeEventListener(e, fullScreenChange))
    }
  }, [])

  return (
    <div
      ref={el => { ref.current = el }}
      role="toolbar"
      aria-label="Chart toolbar"
      className="astroneum-period-bar">
      <div
        className='menu-container'
        role="button"
        tabIndex={0}
        aria-label="Toggle menu"
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onMenuClick() } }}>
        <svg
          className={props.spread ? '' : 'rotate'}
          viewBox="0 0 1024 1024"
          onClick={props.onMenuClick}>
          <path d="M192.04 287.95h640.12a32 32 0 0 0 0-64H192.04a32 32 0 0 0 0 64m640.12 191.22H438.55a32 32 0 0 0 0 64h393.61a32 32 0 0 0 0-64m0 256.63H192.04a32 32 0 0 0 0 64h640.12a32 32 0 0 0 0-64M319.03 351.59l-160 160 160 160z"/>
        </svg>
      </div>
      {props.symbol && (
        <div
          className="symbol"
          role="button"
          tabIndex={0}
          aria-label={`Symbol: ${props.symbol?.shortName ?? props.symbol?.name ?? props.symbol?.ticker ?? ''}`}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onSymbolClick() } }}
          onClick={props.onSymbolClick}>
          {props.symbol.logo && <img alt="symbol" src={props.symbol.logo}/>}
          <span>{props.symbol.shortName ?? props.symbol.name ?? props.symbol.ticker}</span>
        </div>
      )}
      {
        props.periods.map(p => (
          <span
            key={p.text}
            className={`item period ${periodsEqual(p, props.period) ? 'selected' : ''}`}
            role="button"
            tabIndex={0}
            aria-pressed={periodsEqual(p, props.period)}
            aria-label={`Period: ${p.text}`}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onPeriodChange(p) } }}
            onClick={() => { props.onPeriodChange(p) }}>
            {p.text}
          </span>
        ))
      }
      <div
        className='item tools'
        role="button"
        tabIndex={0}
        aria-label={i18n('indicator', props.locale)}
        title={i18n('indicator', props.locale)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onIndicatorClick() } }}
        onClick={props.onIndicatorClick}>
        <svg viewBox="0 0 20 20">
          <path d="M15.87 20H3.65A3.6 3.6 0 0 1 0 16.29V3.71C0 1.61 1.59 0 3.65 0h12.22a3.6 3.6 0 0 1 3.65 3.71c0 .64-.31.81-.95.81s-.95-.33-.95-.81c0-.97-.79-1.77-1.75-1.77H3.65c-.95 0-1.75.8-1.75 1.77v12.58c0 .97.8 1.77 1.75 1.77h12.22c.96 0 1.75-.8 1.75-1.77 0-.48.48-.97.95-.97.48 0 .95.49.95.97A3.7 3.7 0 0 1 15.87 20m-.95-7.1c-.16 0-.48 0-.63-.16l-3.02-3.39a.77.77 0 0 1 0-1.12.75.75 0 0 1 1.11 0l3.02 3.38a.8.8 0 0 1 0 1.13c0 .16-.16.16-.48.16m-3.49.33c-.16 0-.32 0-.48-.17q-.48-.48 0-.96l4.13-4.36q.48-.48.95 0 .48.48 0 .97l-4.13 4.35c-.15.17-.31.17-.47.17m-1.11-9.52c.31 0 1.11.16 1.11.97 0 .64-.95.48-1.27.48-1.43 0-1.91.81-2.06 1.45l-.32 1.94h1.59c.31 0 .63.32.63.64 0 .33-.32.65-.63.65H7.62l-1.11 5q-.16 1.45-1.11 1.45t-.48-1.45L6.03 10H4.6c-.31 0-.63-.32-.63-.65 0-.64.32-.8.63-.8h1.75l.48-2.1c.31-2.74 2.69-2.9 3.49-2.74m8.09 2.9c.16-.48.48-.64.96-.64.47.16.63.48.63.97l-1.59 6.45c-.16.48-.47.64-.95.64-.48-.16-.63-.48-.63-.97z"/>
        </svg>
        <span>{i18n('indicator', props.locale)}</span>
      </div>
      {props.onScriptClick && (
        <div
          className='item tools'
          role="button"
          tabIndex={0}
          aria-label={i18n('script_editor', props.locale)}
          title={i18n('script_editor', props.locale)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onScriptClick?.() } }}
          onClick={props.onScriptClick}>
          <svg viewBox="0 0 20 20">
            <path d="m6.2 4.3 1.4 1.4L3.3 10l4.3 4.3-1.4 1.4L.5 10Zm7.6 0 5.7 5.7-5.7 5.7-1.4-1.4 4.3-4.3-4.3-4.3ZM11 2.8l1.9.5L9 17.2l-1.9-.5Z"/>
          </svg>
          <span>{i18n('script_editor', props.locale)}</span>
        </div>
      )}
      <div
        className='item tools'
        role="button"
        tabIndex={0}
        aria-label={i18n('timezone', props.locale)}
        title={i18n('timezone', props.locale)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onTimezoneClick() } }}
        onClick={props.onTimezoneClick}>
        <svg width="20" height="20" viewBox="0 0 20 20">
          <path d="M18.54 9.09a10.2 10.2 0 0 0-2.96-6.45A9 9 0 0 0 9.28 0Q7.4 0 5.67.78L5.65.8l-.03.01a9 9 0 0 0-2.91 2.12A10 10 0 0 0 .72 6.11a11 11 0 0 0-.39 6.5 10 10 0 0 0 2.3 4.35 9 9 0 0 0 5.3 2.91l.06.02q.5.08 1.01.08h.21c.4 0 1.17-.03 1.8-.27a.7.7 0 0 0 .36-.36.7.7 0 0 0 .03-.53.67.67 0 0 0-.84-.43c-.47.18-1.1.21-1.36.21h-.1q.17-.48.05-1.04c-.15-.66-.64-1.21-1.57-1.75l-.39-.23c-.62-.36-.96-.54-1.16-.84s-.34-.74-.51-1.75a2.1 2.1 0 0 0-1.01-1.52q-.55-.3-1.32-.31-.54 0-1.18.15l-.59.16a8.8 8.8 0 0 1 3.57-8.73q.01.43.19.84.45 1.05 1.84 1.33l.12.01h.04c.09 0 .39.01.71.14q.64.28.76 1c.2 1.56.42 4.38.14 5.29l-.03.23c0 .37.29.69.64.69q.28-.01.46-.2c.12-.13 2.76-3.01 3.46-3.97l.26-.32c.34-.43.69-.86.82-1.51.15-.69 0-1.46-.46-2.41a4 4 0 0 1-.4-1.1l.06-.04a8.7 8.7 0 0 1 3.65 6.48c.04.37.31.63.65.63h.06c.35-.01.61-.34.58-.73M3.19 12.56q.45 0 .71.15c.18.12.29.28.34.56.2 1.07.37 1.79.76 2.34.38.53.86.79 1.58 1.21l.03.01.35.2c.74.43.9.72.94.86s-.05.34-.15.54a8.1 8.1 0 0 1-6.01-5.6c.42-.13.97-.27 1.45-.27m9.6-8.04c.64 1.31.36 1.67-.21 2.37l-.28.36c-.35.48-1.28 1.53-2.09 2.43q0-.66-.06-1.49c-.08-1.23-.22-2.28-.22-2.32v-.04a2.6 2.6 0 0 0-1.61-2.07 3 3 0 0 0-1.13-.22q-.67-.17-.85-.55c-.14-.3-.05-.74.04-1.02a7.5 7.5 0 0 1 6.03.08q-.11.2-.16.5a4 4 0 0 0 .54 1.97" />
          <path d="M15.22 9.72c-2.63 0-4.77 2.3-4.77 5.14S12.58 20 15.22 20 20 17.7 20 14.86s-2.15-5.14-4.78-5.14m0 8.88c-1.91 0-3.48-1.68-3.48-3.75s1.56-3.75 3.48-3.75c1.93 0 3.49 1.68 3.49 3.75s-1.57 3.75-3.49 3.75"/>
          <path d="M15.69 15.05v-2.37c0-.38-.29-.7-.64-.7s-.65.32-.65.7v2.66q0 .28.19.49l1.16 1.27q.19.19.46.2.26-.01.46-.2a1 1 0 0 0 .18-.5 1 1 0 0 0-.18-.49z"/>
        </svg>
        <span>{i18n('timezone', props.locale)}</span>
      </div>
      <div
        className='item tools'
        role="button"
        tabIndex={0}
        aria-label={i18n('setting', props.locale)}
        title={i18n('setting', props.locale)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onSettingClick() } }}
        onClick={props.onSettingClick}>
        <svg viewBox="0 0 20 20">
          <path d="m19.74 12.54-1.55-1.25a8 8 0 0 0 0-2.58l1.55-1.25a.7.7 0 0 0 .22-.78l-.03-.06a9 9 0 0 0-1.88-3.08l-.04-.05a.8.8 0 0 0-.83-.21l-1.91.65a8 8 0 0 0-2.35-1.29l-.37-1.9a.7.7 0 0 0-.61-.57l-.07-.01a11 11 0 0 0-3.74 0l-.07.01a.7.7 0 0 0-.61.57l-.37 1.91Q5.8 3.1 4.75 3.93l-1.93-.65a.8.8 0 0 0-.83.21l-.04.05A10 10 0 0 0 .07 6.62l-.03.06a.7.7 0 0 0 .22.78l1.57 1.26a7 7 0 0 0 0 2.55L.26 12.54a.7.7 0 0 0-.22.78l.03.06a10 10 0 0 0 1.88 3.08l.04.05c.2.22.53.31.83.21l1.93-.65q1.05.83 2.33 1.28l.37 1.91c.06.29.3.52.61.57l.07.01a11 11 0 0 0 3.74 0l.07-.01a.7.7 0 0 0 .61-.57l.37-1.9q1.28-.46 2.35-1.29l1.91.65c.3.1.63.01.83-.21l.04-.05a10 10 0 0 0 1.88-3.08l.03-.06a.7.7 0 0 0-.22-.78m-3.22-3.57a6 6 0 0 1 0 2.06l-.16.9 1.76 1.42q-.4.88-1 1.65l-2.19-.74-.74.58q-.84.66-1.87 1.02l-.9.32-.42 2.17q-1 .1-2 0l-.43-2.17-.89-.33a7 7 0 0 1-1.85-1.02l-.74-.58-2.21.75a9 9 0 0 1-1-1.65l1.78-1.44-.15-.89a6 6 0 0 1 0-2.03l.15-.89-1.78-1.44q.4-.88 1-1.65l2.21.74.74-.57a7 7 0 0 1 1.85-1.02l.9-.32L9 1.67a8 8 0 0 1 2 0l.42 2.16.9.32q1.02.37 1.87 1.02l.74.58 2.19-.74q.6.78 1.01 1.65l-1.77 1.42zM10 5.85a4.05 4.05 0 0 0-4.15 3.93A4.05 4.05 0 0 0 10 13.71a4.05 4.05 0 0 0 4.15-3.93A4.05 4.05 0 0 0 10 5.85m1.87 5.7a2.7 2.7 0 0 1-1.87.73c-.7 0-1.37-.26-1.87-.73a2.5 2.5 0 0 1-.77-1.77c0-.67.28-1.29.77-1.77.5-.47 1.17-.73 1.87-.73s1.37.26 1.87.73a2.4 2.4 0 0 1 0 3.54" />
        </svg>
        <span>{i18n('setting', props.locale)}</span>
      </div>
      <div
        className='item tools'
        role="button"
        tabIndex={0}
        aria-label={i18n('screenshot', props.locale)}
        title={i18n('screenshot', props.locale)}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onScreenshotClick() } }}
        onClick={props.onScreenshotClick}>
        <svg viewBox="0 0 20 20">
          <path d="M6.51 1h6.98c.15 0 .28.11.31.26l.23 1.26c.11.61.62 1.05 1.23 1.05h2.24c1.38 0 2.5 1.15 2.5 2.57v10.29A2.54 2.54 0 0 1 17.5 19h-15A2.54 2.54 0 0 1 0 16.43V6.14a2.54 2.54 0 0 1 2.5-2.57h2.24c.61 0 1.12-.44 1.23-1.05l.23-1.26A.3.3 0 0 1 6.51 1m8.75 3.86a2.5 2.5 0 0 1-2.46-2.1l-.09-.47H7.29l-.09.47a2.5 2.5 0 0 1-2.46 2.1H2.5c-.69 0-1.25.57-1.25 1.28v10.29c0 .71.56 1.28 1.25 1.28h15c.69 0 1.25-.57 1.25-1.28V6.14c0-.71-.56-1.28-1.25-1.28zM4.38 6.79H3.12a.64.64 0 0 1-.62-.65c0-.35.28-.64.62-.64h1.26c.34 0 .62.29.62.64s-.28.65-.62.65M10 6.14a5.4 5.4 0 0 0-5.31 5.47A5.4 5.4 0 0 0 10 17.07a5.4 5.4 0 0 0 5.31-5.46A5.4 5.4 0 0 0 10 6.14m0 1.29c1.09 0 2.11.43 2.87 1.22a4.2 4.2 0 0 1 1.19 2.96 4.2 4.2 0 0 1-1.19 2.95 3.96 3.96 0 0 1-5.74 0 4.2 4.2 0 0 1-1.19-2.95 4.2 4.2 0 0 1 1.19-2.96A4 4 0 0 1 10 7.43m0 2.25a1.9 1.9 0 0 0-1.88 1.93A1.9 1.9 0 0 0 10 13.54a1.9 1.9 0 0 0 1.88-1.93A1.9 1.9 0 0 0 10 9.68m0 1.28c.34 0 .62.29.62.65 0 .35-.28.64-.62.64a.63.63 0 0 1-.62-.64c0-.36.28-.65.62-.65"/>
        </svg>
        <span>{i18n('screenshot', props.locale)}</span>
      </div>
      {props.onAlertClick && (
        <div
          className='item tools'
          role="button"
          tabIndex={0}
          aria-label={i18n('alerts', props.locale)}
          title={i18n('alerts', props.locale)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onAlertClick?.() } }}
          onClick={props.onAlertClick}>
          <svg viewBox="0 0 20 20">
            <path d="M10 2a1 1 0 0 1-1-1 1 1 0 0 1 1-1 1 1 0 0 1 1 1 1 1 0 0 1-1 1m6 11 1 1v1H3v-1l1-1V8a6.1 6.1 0 0 1 4.63-5.8A2 2 0 0 1 8 .8c0-.44.36-.8.8-.8s.8.36.8.8V2h.8V.8c0-.44.36-.8.8-.8s.8.36.8.8c0 .55-.25 1.05-.63 1.4A6.1 6.1 0 0 1 16 8zm-7.73 3h3.46a2 2 0 0 1-3.46 0"/>
          </svg>
          <span>{i18n('alerts', props.locale)}</span>
        </div>
      )}
      <div
        className='item tools'
        title={i18n(fullScreen ? 'exit_full_screen' : 'full_screen', props.locale)}
        onClick={() => {
          if (!fullScreen) {
            const el = ref.current?.parentElement
            if (el) { enterFullScreen(el) }
          } else {
            exitFullScreen()
          }
        }}>
        {
          fullScreen ? (
            <>
              <svg viewBox="0 0 20 20">
                <path d="M1.08 0 0 1.08l4.19 4.2-1.64 1.64h4.36V2.56L5.29 4.18zm14.73 5.28L20 1.08 18.92 0l-4.21 4.18-1.62-1.62v4.36h4.36zM4.17 14.7.08 18.81 1.16 20l4.11-4.2 1.64 1.64v-4.36H2.55zm13.28-1.62h-4.36v4.36l1.64-1.64 4.11 4.2 1.08-1.19-4.09-4.11z" />
              </svg>
              <span>{i18n('exit_full_screen', props.locale)}</span>
            </>
            
          ) : (
            <>
              <svg viewBox="0 0 20 20">
                <path d="m2.93 1.77 4.65 4.64L6.39 7.6 1.77 2.93 0 4.7V0h4.7zM6.41 12.4l-4.64 4.64L0 15.28v4.7h4.7l-1.77-1.77 4.65-4.64zM15.28 0l1.76 1.77-4.64 4.64 1.19 1.19 4.64-4.64L20 4.72V0zm-1.71 12.4-1.19 1.19 4.64 4.64L15.25 20h4.73v-4.72l-1.77 1.76z"/>
              </svg>
              <span>{i18n('full_screen', props.locale)}</span>
            </>
          )
        }
      </div>
    </div>
  )
}

export default PeriodBar
