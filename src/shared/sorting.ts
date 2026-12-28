// Object order also determines the order of the choices in the sidebar.
export const projectOrders = { updated: '最近更新优先', name: '项目名升序', count: '会话最多优先' }
export const sessionOrders = {
  updated: '最近更新优先', created: '最新创建优先', oldest: '最早创建优先',
  messages: '消息最多优先', title: '标题升序',
}
export type ProjectOrder = keyof typeof projectOrders
export type SessionOrder = keyof typeof sessionOrders
export interface ListOrder { project: ProjectOrder; session: SessionOrder }

export function isListOrder(value: unknown): value is ListOrder {
  if (!value || typeof value !== 'object') return false
  const { project, session } = value as Partial<ListOrder>
  return typeof project === 'string' && Object.hasOwn(projectOrders, project) &&
    typeof session === 'string' && Object.hasOwn(sessionOrders, session)
}

export function shortPath(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path
}
