import { common, createLowlight } from 'lowlight'
import powershell from 'highlight.js/lib/languages/powershell'
import dockerfile from 'highlight.js/lib/languages/dockerfile'

const highlighter = createLowlight({ ...common, powershell, dockerfile })
highlighter.registerAlias({
  javascript: ['jsx', 'cjs', 'mjs'], typescript: ['tsx', 'cts', 'mts'],
  bash: ['sh', 'zsh', 'shell'], powershell: ['ps1', 'psm1', 'psd1', 'pwsh'],
  python: ['pyw', 'pyi'], json: ['jsonc', 'jsonl'], yaml: ['yml'],
  xml: ['htm', 'svg', 'vue'], ini: ['toml', 'env', 'properties'],
  markdown: ['mdown', 'mkd', 'mdx'], cpp: ['hpp', 'cxx', 'cc'],
})

export type Token = [text: string, classes: string]
type Nodes = ReturnType<typeof highlighter.highlight>['children']

function tokenize(language: string, source: string) {
  if (!highlighter.registered(language)) return null
  const tokens: Token[] = []
  // Only send text and token classes back. Never interpret the file as HTML.
  function walk(nodes: Nodes, classes = '') {
    for (const node of nodes) {
      if (node.type === 'text') tokens.push([node.value, classes])
      if (node.type === 'element') {
        const names = node.properties.className
        walk(node.children, Array.isArray(names) ? names.join(' ') : classes)
      }
      if (tokens.length > 20000) throw Error('Too many tokens')
    }
  }
  walk(highlighter.highlight(language, source).children)
  return tokens
}

self.onmessage = ({ data: { id, language, source } }) => {
  let tokens = null
  try { tokens = tokenize(language, source) } catch { /* Keep the plain text. */ }
  self.postMessage({ id, tokens })
}
