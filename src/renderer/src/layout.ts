import { useEffect, useState } from 'react'

// Only display preferences. PTY ownership and file access are always checked by Main.
let values = new Map<string, unknown>()
let scheduled = false
export let safeMode = false

export async function loadLayout(): Promise<void> {
  const { layout, safe } = await window.workbench.recover()
  safeMode = safe
  if (safe) document.documentElement.dataset.safeMode = 'true'
  if (layout) {
    try { values = new Map(JSON.parse(layout)) } catch { values.clear() }
  }
}

export function recall<T>(key: string, fallback: T): T {
  return values.has(key) ? values.get(key) as T : fallback
}

export function remember(key: string, value: unknown): void {
  if (Object.is(values.get(key), value)) return
  if (value === undefined) values.delete(key)
  else values.set(key, value)
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    // Trim old directory expansions first. Never persist the terminal stream.
    let json = JSON.stringify([...values])
    if (json.length > 256 * 1024) {
      for (const k of values.keys()) if (k.startsWith('tree:')) values.delete(k)
      json = JSON.stringify([...values])
    }
    if (json.length <= 256 * 1024) window.workbench.saveLayout(json)
  })
}

export function useRemembered<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => recall(key, initial))
  useEffect(() => { remember(key, value) }, [key, value])
  return [value, set] as const
}
