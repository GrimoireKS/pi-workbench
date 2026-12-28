import { useEffect, useRef, useState } from 'react'
import type { WebAction, WebState } from '../../../shared/protocol'
import { useWorkbench } from '../stores/workbench'

export function BrowserPanel() {
  const request = useWorkbench(s => s.webRequest)
  const visible = useWorkbench(s => s.rightPanelOpen && !s.searchOpen && !s.settingsOpen)
  const holder = useRef<HTMLDivElement>(null)
  const [address, setAddress] = useState('')
  const [state, setState] = useState<WebState>()
  const [error, setError] = useState('')
  async function run(action: WebAction) {
    try {
      const next = await window.workbench.browser(action)
      setState(next)
      if (action.action === 'go') setError('')
    } catch { setError('请输入有效的 HTTP 或 HTTPS 地址。') }
  }
  useEffect(() => {
    if (!request) return
    setAddress(request.url)
    void run({ action: 'go', url: request.url })
    useWorkbench.setState({ webRequest: null })
  }, [request])
  useEffect(() => { if (state?.url) setAddress(state.url) }, [state?.url])
  useEffect(() => {
    const element = holder.current
    if (!element || !visible) return
    let previous = ''
    function update() {
      const rect = element!.getBoundingClientRect()
      const bounds = { x: Math.max(0, Math.ceil(rect.x)), y: Math.max(0, Math.ceil(rect.y)),
        width: Math.floor(rect.width), height: Math.floor(rect.height) }
      const key = JSON.stringify(bounds)
      if (previous !== key) { previous = key; void run({ action: 'bounds', ...bounds }) }
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    update()
    const timer = setInterval(() => { update(); void run({ action: 'state' }) }, 500)
    return () => {
      observer.disconnect()
      clearInterval(timer)
      void window.workbench.browser({ action: 'hide' }).catch(() => {})
    }
  }, [visible])
  return <section className="flex h-full flex-col text-xs" aria-label="内置浏览器">
    <form className="flex items-center gap-1 border-b border-line p-1" onSubmit={e => {
      e.preventDefault()
      const input = address.trim()
      const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:|\/|$)/i.test(input)
      const url = input.includes('://') ? input : (local ? 'http://' : 'https://') + input
      void run({ action: 'go', url })
    }}>
      <button type="button" className="quiet-button size-6" title="后退" disabled={!state?.back} onClick={() => void run({ action: 'back' })}>←</button>
      <button type="button" className="quiet-button size-6" title="前进" disabled={!state?.forward} onClick={() => void run({ action: 'forward' })}>→</button>
      <button type="button" className="quiet-button size-6" title={state?.loading ? '停止' : '刷新'}
        onClick={() => void run({ action: state?.loading ? 'stop' : 'reload' })}>{state?.loading ? '×' : '↻'}</button>
      <input className="h-7 min-w-0 flex-1 rounded border border-line bg-raised px-2" aria-label="网址" placeholder="localhost:3000"
        value={address} onFocus={e => e.target.select()} onChange={e => setAddress(e.target.value)} />
      <button className="quiet-button size-6" title="访问">↵</button>
      <button type="button" className="quiet-button size-6" disabled={!state?.url} title="在系统浏览器中打开"
        onClick={() => void window.workbench.openExternal({ url: state!.url }).catch(() => setError('无法在系统浏览器打开'))}>↗</button>
    </form>
    {(error || state?.error) && <p className="p-2 text-danger">{error || state?.error}</p>}
    {!state?.url && !state?.loading && <p className="p-3 text-muted">输入网址，或按住 Ctrl / ⌘ 点击终端内的网址。</p>}
    <div ref={holder} className="min-h-0 flex-1" />
  </section>
}
