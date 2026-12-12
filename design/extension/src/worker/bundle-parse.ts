// Pulling the pieces that the door draws out of a bundle's authored files.
//
// This is plain string work, with no HTML parser: the worker has no DOM, and
// what it needs is narrow. It needs the `<style>` blocks and the top-level
// children of `<body>`, so a small tag scanner does it, and tests cover its
// edge cases.

import type { ComponentDoc, Stage } from '../contract'

/** Elements that never have a closing tag, so the scanner must not wait for one. */
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi

/** The contents of every `<style>` block, in document order. */
export function extractStyleBlocks(html: string): string[] {
  return [...html.matchAll(STYLE_BLOCK)].map((match) => match[1] ?? '')
}

/** The `href` of each `<link rel="stylesheet">` in a document, in order. */
export function stylesheetLinks(html: string): string[] {
  const hrefs: string[] = []
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    if (!/\brel\s*=\s*["']?[^"'>]*\bstylesheet\b/i.test(tag)) continue
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const value = (href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim()
    if (value) hrefs.push(value)
  }
  return hrefs
}

/** The markup with its `<style>` blocks taken out, because they travel as `inlineStyles`. */
export function removeStyleBlocks(html: string): string {
  return html.replace(STYLE_BLOCK, '')
}

/**
 * The inner HTML of `<body>`, or the whole input when there is no `<body>`.
 * A `component.html` is a full document by convention, but a fragment still
 * draws.
 */
export function extractBodyHtml(html: string): string {
  const open = /<body\b[^>]*>/i.exec(html)
  if (!open) {
    return html
      .replace(/<!doctype[^>]*>/gi, '')
      .replace(/<\/?html\b[^>]*>/gi, '')
      .replace(/<head\b[\s\S]*?<\/head\s*>/gi, '')
  }
  const start = open.index + open[0].length
  const close = html.toLowerCase().lastIndexOf('</body>')
  return close > start ? html.slice(start, close) : html.slice(start)
}

/**
 * Split a body into its top-level elements, in order. Each is a stage: by the
 * bundle format's convention a `component.html` has one stage marked
 * `data-mode="light"` and one marked `data-mode="dark"`. Text between elements
 * is dropped. A body with no elements is one stage holding the body itself.
 */
export function extractStages(bodyHtml: string): Stage[] {
  const stages: Stage[] = []
  let depth = 0
  let elementStart = -1
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g
  for (const match of bodyHtml.matchAll(tagPattern)) {
    const [raw, slash, rawName = '', attributes = ''] = match
    const name = rawName.toLowerCase()
    if (VOID_ELEMENTS.has(name) || attributes.trimEnd().endsWith('/')) {
      // A self-closing element at the top level is a stage of its own.
      if (depth === 0) stages.push({ mode: modeAttribute(attributes), html: raw })
      continue
    }
    if (!slash) {
      if (depth === 0) elementStart = match.index
      depth += 1
      continue
    }
    depth -= 1
    if (depth === 0 && elementStart >= 0) {
      const html = bodyHtml.slice(elementStart, match.index + raw.length)
      stages.push({ mode: modeAttribute(openingAttributes(html)), html })
      elementStart = -1
    }
    // A stray close tag would drive the depth below zero and mis-slice the rest.
    if (depth < 0) depth = 0
  }
  if (stages.length === 0) {
    const trimmed = bodyHtml.trim()
    return trimmed ? [{ mode: null, html: trimmed }] : []
  }
  return stages
}

function openingAttributes(elementHtml: string): string {
  return /^<[a-zA-Z][a-zA-Z0-9-]*\b([^>]*)>/.exec(elementHtml)?.[1] ?? ''
}

function modeAttribute(attributes: string): string | null {
  const match = /\bdata-mode\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes)
  if (!match) return null
  return (match[2] ?? match[3] ?? match[4] ?? '').trim() || null
}

// ── component.md ─────────────────────────────────────────────────────────────

/** The five headings that the bundle format fixes. */
const DOC_SECTIONS = ['Anatomy', 'Variants', 'States', 'Usage', 'Accessibility'] as const

/**
 * Split `component.md` into its five fixed sections, as written. Null when it
 * has none of them, so a component with no doc shows no empty headings.
 */
export function parseComponentDoc(markdown: string): ComponentDoc | null {
  const found = new Map<string, string>()
  const marks = [...markdown.matchAll(/^#{1,6}\s*([A-Za-z][A-Za-z ]*?)\s*$/gm)].map((match) => ({
    name: (match[1] ?? '').trim(),
    start: match.index,
    end: match.index + match[0].length,
  }))
  for (const [index, mark] of marks.entries()) {
    const canonical = DOC_SECTIONS.find((section) => section.toLowerCase() === mark.name.toLowerCase())
    if (!canonical) continue
    const next = marks[index + 1]?.start ?? markdown.length
    found.set(canonical, markdown.slice(mark.end, next).trim())
  }
  if (found.size === 0) return null
  return {
    anatomy: found.get('Anatomy') ?? '',
    variants: found.get('Variants') ?? '',
    states: found.get('States') ?? '',
    usage: found.get('Usage') ?? '',
    accessibility: found.get('Accessibility') ?? '',
  }
}

/**
 * The number of list items in a section of `component.md`. The bundle format
 * has no markup for variants, so the doc's list is the only honest count. A
 * section with no list is null.
 */
export function countDocListItems(section: string | undefined): number | null {
  if (!section) return null
  const items = section.split('\n').filter((line) => /^\s{0,3}([-*+]|\d+[.)])\s+\S/.test(line))
  return items.length > 0 ? items.length : null
}

/** A group's label in sentence case. */
export function sentenceCaseLabel(key: string): string {
  const spaced = key.replace(/[-_]/g, ' ').trim()
  return spaced.charAt(0).toUpperCase() + spaced.slice(1)
}
