import type { ILink, Terminal } from '@xterm/xterm'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { useWorkbench } from '../stores/workbench'

export function activateLink(ptyId: string, event: MouseEvent, target: string) {
  event.preventDefault()
  if (navigator.platform.includes('Mac') ? !event.metaKey : !event.ctrlKey) return
  void useWorkbench.getState().openLink(ptyId, target)
}

// Use terminal cells for coordinates. UTF-16 offsets alone lose alignment after CJK or emoji.
export function registerLinks(term: Terminal, ptyId: string) {
  const activate = (event: MouseEvent, text: string) => activateLink(ptyId, event, text)
  term.loadAddon(new WebLinksAddon(activate))
  term.registerLinkProvider({
    provideLinks(y, callback) {
      const buffer = term.buffer.active
      let first = y - 1
      while (first > 0 && first > y - 10 && buffer.getLine(first)?.isWrapped) first--
      let text = ''
      const cells: { x: number; y: number }[] = []
      for (let row = first; row < y + 9; row++) {
        const line = buffer.getLine(row)
        if (!line || (row > first && !line.isWrapped)) break
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x)
          if (!cell?.getWidth()) continue
          const value = cell.getChars() || ' '
          text += value
          for (let i = 0; i < value.length; i++) cells.push({ x: x + 1, y: row + 1 })
        }
      }
      const links: ILink[] = []
      const tokens = /["'`]([^"'`\r\n]{1,4096})["'`]|[^\s"'`<>|()[\]{}，。]+/gu
      for (const match of text.matchAll(tokens)) {
        const target = match[1] ?? match[0].replace(/[,;.!?]+$/, '')
        if (!target || target.length > 4096 || /^https?:/i.test(target) ||
          !(/[\\/]/.test(target) || /\.[\w+-]+(?::\d+(?::\d+)?|#L\d+)?$/.test(target))) continue
        const index = match.index + (match[1] ? 1 : 0)
        const start = cells[index], end = cells[index + target.length - 1]
        if (start.y <= y && y <= end.y) links.push({ range: { start, end }, text: target, activate })
      }
      callback(links)
    },
  })
}
