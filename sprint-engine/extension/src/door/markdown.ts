// A task's description, drawn from its Markdown as elements and text, never
// as markup: headings, paragraphs, lists, quotes, code, and bold, italic and
// code within a line. A link shows its words, and its address on hover,
// because a frame cannot open a page.

import type { Make } from './dom'

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\n]+\*)|(_[^_\n]+_)|(\[[^\]\n]+\]\([^)\s]+\))/

function inline(make: Make, text: string): Array<Node | string> {
  const out: Array<Node | string> = []
  let rest = text
  for (;;) {
    const match = INLINE.exec(rest)
    if (!match) break
    if (match.index > 0) out.push(rest.slice(0, match.index))
    const token = match[0]
    if (match[1]) out.push(make('code', { text: token.slice(1, -1) }))
    else if (match[2] || match[3]) out.push(make('strong', {}, ...inline(make, token.slice(2, -2))))
    else if (match[4] || match[5]) out.push(make('em', {}, ...inline(make, token.slice(1, -1))))
    else {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
      out.push(make('span', { class: 'sb-md-link', text: link?.[1] ?? token, title: link?.[2] ?? '' }))
    }
    rest = rest.slice(match.index + token.length)
  }
  if (rest) out.push(rest)
  return out
}

export function markdown(make: Make, source: string): HTMLElement {
  const root = make('div', { class: 'sb-md' })
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let at = 0
  while (at < lines.length) {
    const line = lines[at] as string
    if (/^\s*```/.test(line)) {
      const code: string[] = []
      at += 1
      while (at < lines.length && !/^\s*```/.test(lines[at] as string)) code.push(lines[at++] as string)
      at += 1
      root.append(make('pre', {}, make('code', { text: code.join('\n') })))
      continue
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line)
    if (heading) {
      const level = Math.min(6, (heading[1] as string).length + 2) as 3 | 4 | 5 | 6
      root.append(make(`h${level}`, {}, ...inline(make, heading[2] as string)))
      at += 1
      continue
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line)
      const list = make(ordered ? 'ol' : 'ul')
      while (at < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[at] as string)) {
        list.append(make('li', {}, ...inline(make, (lines[at] as string).replace(/^\s*([-*+]|\d+[.)])\s+/, ''))))
        at += 1
      }
      root.append(list)
      continue
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (at < lines.length && /^\s*>/.test(lines[at] as string)) quote.push((lines[at++] as string).replace(/^\s*>\s?/, ''))
      root.append(make('blockquote', {}, ...inline(make, quote.join(' '))))
      continue
    }
    if (!line.trim()) {
      at += 1
      continue
    }
    const paragraph: string[] = []
    while (at < lines.length && (lines[at] as string).trim() && !/^\s*(```|#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/.test(lines[at] as string)) {
      paragraph.push((lines[at++] as string).trim())
    }
    if (paragraph.length === 0) {
      paragraph.push(line.trim())
      at += 1
    }
    root.append(make('p', {}, ...inline(make, paragraph.join(' '))))
  }
  return root
}
