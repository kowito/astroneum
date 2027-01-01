import PeriodBar from './period-bar'
import DrawingBar from './drawing-bar'
import IndicatorModal from './indicator-modal'
import TimezoneModal from './timezone-modal'
import SettingModal from './setting-modal'
import ScreenshotModal from './screenshot-modal'
import IndicatorSettingModal from './indicator-setting-modal'
import SymbolSearchModal from './symbol-search-modal'
import AlertModal from './alert-modal'
import WatchlistWidget from './watchlist'
import { lazyDialog } from './lazyDialog'

// Only for scripts. The editor brings the script engine with it.
const ScriptEditorModal = lazyDialog(() => import('./script-editor-modal'))
const ScriptSettingModal = lazyDialog(() => import('./script-setting-modal'))
const ScriptReportModal = lazyDialog(() => import('./script-report-modal'))

export {
  PeriodBar, DrawingBar, IndicatorModal,
  TimezoneModal, SettingModal, ScreenshotModal,
  IndicatorSettingModal, SymbolSearchModal,
  AlertModal, ScriptEditorModal, ScriptSettingModal, ScriptReportModal, WatchlistWidget
}