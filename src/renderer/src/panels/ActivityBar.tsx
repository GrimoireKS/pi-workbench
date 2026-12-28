import { useWorkbench } from '../stores/workbench'
import { Icon } from './presentation'

const views = [
  ['sessions', '历史会话', 'clock'],
  ['explorer', '文件管理器', 'folder'],
] as const

export function ActivityBar() {
  const leftView = useWorkbench((s) => s.leftView)
  const theme = useWorkbench((s) => s.theme)
  const { setLeftView, setSearchOpen, setSettingsOpen, toggleTheme } = useWorkbench.getState()
  const themeLabel = theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'

  return (
    <nav aria-label="工作台快捷栏" className="flex w-[44px] shrink-0 flex-col items-center border-r border-line bg-surface">
      <div aria-hidden="true" className="app-drag h-10 w-full shrink-0 border-b border-line" />
      <div className="flex flex-col items-center gap-1 pt-2">
        {views.map(([view, label, icon]) => (
          <button key={view} type="button" className="activity-button" title={label} aria-label={label}
            aria-pressed={leftView === view} aria-controls={`sidebar-${view}`} onClick={() => setLeftView(view)}>
            <Icon name={icon} className="size-[18px]" />
          </button>
        ))}
      </div>
      <div className="mt-auto flex flex-col items-center gap-1 pb-2.5">
        <button type="button" className="activity-button" title="全文搜索（⌘K；终端内 ⌘⇧F）" aria-label="全文搜索"
          aria-haspopup="dialog" aria-keyshortcuts="Meta+K Control+K Meta+Shift+F" onClick={() => setSearchOpen(true)}>
          <Icon name="search" className="size-[18px]" />
        </button>
        <button type="button" className="activity-button" title={themeLabel} aria-label={themeLabel} onClick={toggleTheme}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} className="size-[18px]" />
        </button>
        <button type="button" className="activity-button" title="设置" aria-label="设置"
          aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
          <Icon name="settings" className="size-[18px]" />
        </button>
      </div>
    </nav>
  )
}
