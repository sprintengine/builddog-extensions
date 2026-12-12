// Making a bundle's markup and CSS safe to draw in a shadow root.
//
// The door draws each preview in a shadow root inside its own frame, not in a
// document of its own. Two things follow. Markup must carry nothing that runs
// or reaches out, so scripts, event handler attributes and outbound links are
// removed here, before anything leaves the worker. And a bundle's CSS that
// styles `:root`, `html` or `body` would match nothing in a shadow root, so
// those selectors are rewritten to `:host`.

/**
 * Remove anything that would run or reach outside: scripts, `<link>`,
 * `<base>`, refresh `<meta>`, inline event handlers, and every `src`, `href`,
 * `poster` or `srcset` that is not a fragment or a `data:` URL (which takes
 * `javascript:` links with it). The reader has already inlined what it could
 * find inside the bundle.
 */
export function stripActiveContent(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<link\b[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s"'>]+/gi, '')
    .replace(
      /\s(src|href|xlink:href|poster|srcset)\s*=\s*("([^"]*)"|'([^']*)')/gi,
      (whole, attribute: string, _quoted: string, double?: string, single?: string) => {
        const value = (double ?? single ?? '').trim()
        if (!value || value.startsWith('#') || value.startsWith('data:')) return whole
        return ` ${attribute}=""`
      },
    )
}

const HOST = '\u0000host\u0000'

/** The simple selectors that may follow a root selector in one compound: classes, ids, attributes, pseudo-classes. */
const COMPOUND_TAIL = /^((?:\.[\w-]+|#[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(?:\([^)]*\))?)*)/

function rewriteSelector(selector: string): string {
  let marked = selector
    .replace(/:root(?![\w-])/gi, HOST)
    .replace(/(^|[\s>+~(,])(html|body)(?![\w-])/gi, (_whole, before: string) => `${before}${HOST}`)
  // Two roots in a row (`html body`, `:root > body`) are one host.
  marked = marked.replace(new RegExp(`${HOST}(\\s*>?\\s*${HOST})+`, 'g'), HOST)
  let out = ''
  for (;;) {
    const at = marked.indexOf(HOST)
    if (at < 0) return out + marked
    out += marked.slice(0, at)
    marked = marked.slice(at + HOST.length)
    const tail = COMPOUND_TAIL.exec(marked)?.[1] ?? ''
    out += tail ? `:host(${tail})` : ':host'
    marked = marked.slice(tail.length)
  }
}

/** A selector that is the host itself, as `body` or `:root[data-mode="dark"]` become. */
const HOST_ITSELF = /^\s*:host(\([^)]*\))?\s*$/
/** A height or minimum height given in viewport units (`100vh`, `100dvh`). */
const VIEWPORT_HEIGHT = /^\s*(min-)?height\s*:[^;]*\d(?:[sdl]?vh)\b/i

/** Split a selector list on its top-level commas. */
function splitSelectors(prelude: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < prelude.length; index += 1) {
    const char = prelude[index]
    if (char === '(' || char === '[') depth += 1
    else if (char === ')' || char === ']') depth = Math.max(0, depth - 1)
    else if (char === ',' && depth === 0) {
      parts.push(prelude.slice(start, index))
      start = index + 1
    }
  }
  parts.push(prelude.slice(start))
  return parts
}

function removeComments(css: string): string {
  let out = ''
  let quote: string | null = null
  for (let index = 0; index < css.length; index += 1) {
    const char = css[index] as string
    if (quote) {
      out += char
      if (char === '\\') out += css[++index] ?? ''
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      out += char
      continue
    }
    if (char === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2)
      index = end < 0 ? css.length : end + 1
      continue
    }
    out += char
  }
  return out
}

/**
 * Rewrite a style sheet for a shadow root: `:root`, `html` and `body` in a
 * rule's selectors become `:host` (with any class, attribute or pseudo-class
 * on them moved inside, as in `:host(.dark)`). Comments and `@import` rules
 * are removed. At-rule preludes are left as they are, and so are
 * declarations, except one: a `height` or `min-height` in viewport units on
 * the host itself. A page's `body { min-height: 100vh }` would make each
 * preview as tall as the door, so it is dropped.
 */
export function scopeCssToHost(css: string): string {
  const source = removeComments(css).replace(/@import\s+[^;]+;/gi, '')
  let out = ''
  let segmentStart = 0
  let quote: string | null = null
  // Whether the rule being read styles the host itself.
  let onHost = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quote) {
      if (char === '\\') index += 1
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '{') {
      const prelude = source.slice(segmentStart, index)
      const selectors = prelude.trim().startsWith('@') ? null : splitSelectors(prelude).map(rewriteSelector)
      onHost = selectors?.some((selector) => HOST_ITSELF.test(selector)) ?? false
      out += selectors ? selectors.join(',') : prelude
      out += '{'
      segmentStart = index + 1
    } else if (char === '}' || char === ';') {
      const declaration = source.slice(segmentStart, index)
      // A dropped declaration takes its semicolon with it, and keeps the brace that closes the rule.
      if (onHost && VIEWPORT_HEIGHT.test(declaration)) out += char === '}' ? '}' : ''
      else out += declaration + char
      if (char === '}') onHost = false
      segmentStart = index + 1
    }
  }
  return out + source.slice(segmentStart)
}
