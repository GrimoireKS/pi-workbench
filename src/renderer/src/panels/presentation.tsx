import type { TurnStatus } from '../../../shared/protocol'

const relative = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' })
const absolute = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

export { shortPath } from '../../../shared/sorting'

export function relativeTime(at: number, now: number): string {
  if (!Number.isFinite(at)) return '—'
  const seconds = Math.round((at - now) / 1000)
  if (Math.abs(seconds) < 60) return '刚刚'
  const units = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [2592000, 'month'], [31536000, 'year']] as const
  for (let i = units.length - 1; i >= 0; i--) {
    const [size, unit] = units[i]
    if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit)
  }
  return '刚刚'
}

export function dateTooltip(at: number): string {
  return Number.isFinite(at) && Math.abs(at) <= 8.64e15 ? absolute.format(at) : ''
}

const paths = {
  alert: <><circle cx="12" cy="12" r="9" /><path d="M12 8v4m0 4h.01" /></>,
  arrowUp: <path d="M12 19V5m-6 6 6-6 6 6" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  clock: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  drive: <><path d="M3 13 6 5h12l3 8" /><rect x="3" y="13" width="18" height="6" rx="2" /><path d="M6 16h1m3 0h1" /></>,
  eye: <><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" /><circle cx="12" cy="12" r="2.5" /></>,
  file: <><path d="M6 3h8l4 4v14H6zM14 3v5h4" /><path d="M9 12h6m-6 4h6" /></>,
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />,
  layers: <path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5" />,
  moon: <path d="M20.8 14.6A9 9 0 0 1 9.4 3.2 9 9 0 1 0 20.8 14.6Z" />,
  panel: <><rect x="3" y="4.5" width="18" height="15" rx="2.5" /><path d="M15 5v14" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: <path d="M20 10a8 8 0 1 0-.8 6M20 5v5h-5" />,
  search: <><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 4.5 4.5" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M10 3h4l.6 2.6 1.4.8 2.6-.8 2 3.4-2 1.8v1.6l2 1.8-2 3.4-2.6-.8-1.4.8L14 21h-4l-.6-2.6-1.4-.8-2.6.8-2-3.4 2-1.8v-1.6l-2-1.8 2-3.4 2.6.8 1.4-.8L10 3Z" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4m0-14.2-1.4 1.4M6.3 17.7l-1.4 1.4" /></>,
  terminal: <><rect x="3" y="4.5" width="18" height="15" rx="3" /><path d="m7 9 3 3-3 3m6 0h4" /></>,
}

export function Icon({ name, className = 'size-4' }: { name: keyof typeof paths; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6}
      strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`}>
      {paths[name]}
    </svg>
  )
}

const turn = {
  running: ['运行中', 'bg-info motion-safe:animate-pulse'],
  idle: ['空闲', 'bg-success'],
  failed: ['失败', 'bg-danger'],
  pending: ['等待桥接状态', 'bg-muted/60'],
} as const

export function StatusDot({ status }: { status: TurnStatus | null }) {
  const [label, color] = turn[status ?? 'pending']
  return <span role="img" aria-label={label} title={label} className={`inline-block size-1.5 shrink-0 rounded-full ${color}`} />
}
