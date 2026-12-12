// The door's pure rules: which projects the rail lists, what each row says,
// which tabs a system has, how a page of specimens is cut, and how a preview's
// markup is prepared. Nothing here touches the DOM or calls the worker, so the
// tests can drive all of it with plain values.

import type {
  BundleReadFailure,
  BundleView,
  GroupView,
  ProjectRow,
  Stage,
  StartingPoint,
  TokenFamiliesView,
} from '../contract'
import { entryKey } from '../contract'
import { words } from './words'

export type Mode = 'light' | 'dark'

// ── The rail ────────────────────────────────────────────────────────────────

/** One design system in the rail, standing for the project that holds it. */
export interface RailEntry {
  /** The system's folder, which is the row's identity. */
  id: string
  project: ProjectRow
  system: NonNullable<ProjectRow['system']>
  /** Why the system cannot be read, from the list or from a later read. */
  failure: { reason: BundleReadFailure; message: string } | null
}

/** The projects that hold a design system, in the order the worker listed them. */
export function railEntries(
  projects: readonly ProjectRow[],
  readFailures: Readonly<Record<string, BundleReadFailure>> = {},
): RailEntry[] {
  const entries: RailEntry[] = []
  for (const project of projects) {
    const system = project.system
    if (!system) continue
    const late = readFailures[system.path]
    entries.push({
      id: system.path,
      project,
      system,
      failure: late ? { reason: late, message: '' } : system.failure,
    })
  }
  return entries
}

/** The title a row shows: the system's own name, else its project's name. */
export function railTitle(entry: RailEntry): string {
  if (!entry.failure && entry.system.identity) return entry.system.identity.name
  return entry.project.name
}

/**
 * The line under a row's title. A broken system says which way it is broken,
 * with its path, so that it is never mistaken for a system with nothing in it.
 */
export function railLine(entry: RailEntry): string {
  if (entry.failure) return failureLine(entry.failure.reason, entry.system.path)
  const identity = entry.system.identity
  return identity ? `${entry.project.name} · ${identity.version}` : entry.project.name
}

export function failureLine(reason: BundleReadFailure, path: string): string {
  switch (reason) {
    case 'missing':
      return words.folderNotFound(path)
    case 'no-manifest':
      return words.noDesignSystemJson(path)
    case 'invalid-manifest':
      return words.manifestCouldNotBeRead(path)
    case 'unreadable':
      return words.folderCouldNotBeRead(path)
  }
}

/** What the canvas says about a system that cannot be read, in the person's terms. */
export function failureTitle(reason: BundleReadFailure): string {
  switch (reason) {
    case 'missing':
      return words.thatFolderIsNoLonger
    case 'no-manifest':
      return words.thatFolderIsNotA
    case 'invalid-manifest':
      return words.manifestCouldNot
    case 'unreadable':
      return words.folderCouldNotBeOpened
  }
}

/** A hint only where the next step is not already one of the buttons beside it. */
export function failureHint(reason: BundleReadFailure): string | null {
  if (reason === 'no-manifest') return words.aDesignSystemIsA
  if (reason === 'unreadable') return words.checkPermissions
  return null
}

/**
 * Whether a row survives the rail's search. It matches the system's name and
 * summary, the project's name and the folder, so that a broken row, which has
 * no name of its own, can still be found by where it lives.
 */
export function railMatches(entry: RailEntry, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  const identity = entry.system.identity
  const haystack = [entry.system.path, entry.project.name, identity?.name ?? '', identity?.summary ?? '']
  return haystack.some((value) => value.toLowerCase().includes(needle))
}

/** The rail's selection kept valid: the same row while it is listed, else the first row. */
export function keepSelection(entries: readonly RailEntry[], selected: string | null): string | null {
  if (selected && entries.some((entry) => entry.id === selected)) return selected
  return entries[0]?.id ?? null
}

// ── Adding a system ─────────────────────────────────────────────────────────

/**
 * The projects that a system can be added to: those with none, and those whose
 * system sits in `design-system/`, which can be replaced. A project that is a
 * design system kept in its own repository is never offered.
 */
export function addTargets(projects: readonly ProjectRow[]): ProjectRow[] {
  return projects.filter((project) => project.system === null || project.system.attached)
}

/** The project that the add screen starts on: the one asked for, else the first with no system. */
export function defaultTarget(targets: readonly ProjectRow[], wanted: string | null): string | null {
  if (wanted && targets.some((project) => project.root === wanted)) return wanted
  return (targets.find((project) => project.system === null) ?? targets[0])?.root ?? null
}

/** One starting point on the add screen. */
export interface StartChoice {
  key: string
  from: StartingPoint
  name: string
  /** The project that a listed system is in, which tells it apart from a template of the same name. */
  project?: string
}

/**
 * The starting points for a project: the example, every readable system that
 * the rail lists apart from the project's own, and an empty system last.
 */
export function startChoices(entries: readonly RailEntry[], target: ProjectRow | null): StartChoice[] {
  const choices: StartChoice[] = [{ key: 'example', from: { kind: 'example' }, name: words.theExample }]
  for (const entry of entries) {
    if (entry.failure || !entry.system.identity) continue
    if (target?.system && target.system.path === entry.system.path) continue
    choices.push({
      key: `system:${entry.system.path}`,
      from: { kind: 'system', path: entry.system.path },
      name: entry.system.identity.name,
      project: entry.project.name,
    })
  }
  choices.push({ key: 'empty', from: { kind: 'empty' }, name: words.emptySystem })
  return choices
}

// ── The canvas's tabs ───────────────────────────────────────────────────────

export type TabId = 'colour' | 'type' | 'spacing' | 'components' | 'patterns' | 'glyphs'

export interface TabItem {
  id: TabId
  label: string
  count: number
}

/**
 * The tabs that this system has something to put in, in a fixed order. A tab
 * for a group that the manifest declares empty would claim that the system has
 * something it has not, so it is left out.
 */
export function canvasTabs(view: BundleView): TabItem[] {
  const tokens = tokenFamilies(view)
  const items: TabItem[] = []
  const push = (id: TabId, label: string, count: number): void => {
    if (count > 0) items.push({ id, label, count })
  }
  push('colour', words.colour, view.specimen.ramp.length)
  push(
    'type',
    words.type,
    tokens.fontSize.length + tokens.fontWeight.length + tokens.fontLine.length + tokens.fontTracking.length,
  )
  push('spacing', words.spacing, tokens.space.length + tokens.size.length + tokens.radius.length + tokens.shadow.length)
  push('components', words.components, groupOf(view, 'components')?.count ?? 0)
  push('patterns', words.patterns, groupOf(view, 'patterns')?.count ?? 0)
  push('glyphs', words.glyphs, groupOf(view, 'glyphs')?.count ?? 0)
  return items
}

/**
 * The tab that shows: the one asked for when this system has it, else the
 * components, else the first that it has. A person on Patterns who selects a
 * system with no patterns lands somewhere real.
 */
export function resolveTab(items: readonly TabItem[], requested: TabId | null): TabId | null {
  if (requested && items.some((item) => item.id === requested)) return requested
  if (items.some((item) => item.id === 'components')) return 'components'
  return items[0]?.id ?? null
}

/** How many specimens a page of Components or Patterns holds. */
export const PAGE_SIZE = 8

/** The slice that one page shows, with the page clamped to the pages that exist. */
export function pageWindow(total: number, page: number): { page: number; pageCount: number; from: number; to: number } {
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const clamped = Math.min(Math.max(1, Math.floor(page) || 1), pageCount)
  const from = (clamped - 1) * PAGE_SIZE
  return { page: clamped, pageCount, from, to: Math.min(total, from + PAGE_SIZE) }
}

/** The token families, with any that an older worker left out treated as empty. */
export function tokenFamilies(view: BundleView): TokenFamiliesView {
  const tokens = view.specimen.tokens as Partial<TokenFamiliesView> | undefined
  return {
    fontSize: tokens?.fontSize ?? [],
    fontWeight: tokens?.fontWeight ?? [],
    fontLine: tokens?.fontLine ?? [],
    fontTracking: tokens?.fontTracking ?? [],
    space: tokens?.space ?? [],
    size: tokens?.size ?? [],
    radius: tokens?.radius ?? [],
    shadow: tokens?.shadow ?? [],
  }
}

export function groupOf(view: BundleView, key: string): GroupView | null {
  return view.groups.find((group) => group.key === key) ?? null
}

/**
 * Which family a colour belongs to: `ref.color.ink-950` is "ink", and
 * `ref.color.green.600` is "green". Both spellings are in use.
 */
export function rampFamily(path: string): string {
  const parts = path.split('.')
  const leaf = parts[parts.length - 1] ?? path
  if (/^\d+$/.test(leaf)) return parts[parts.length - 2] ?? leaf
  const stripped = leaf.replace(/-\d+$/, '')
  return stripped.length > 0 ? stripped : leaf
}

// ── Entries and the "new" markers ───────────────────────────────────────────

/** A manifest entry's stem: `patterns/sign-in.html` is `sign-in`. */
export function stemOf(entry: string): string {
  return (entry.split('/').pop() ?? entry).replace(/\.[a-z]+$/i, '')
}

/**
 * Whether a drawn item was declared in the manifest. Entries are bare stems or
 * paths inside the bundle, and the view's names are always stems.
 */
export function matchesEntry(entries: readonly string[], name: string): boolean {
  return entries.some((entry) => entry === name || stemOf(entry) === name)
}

/** The items of a group that the manifest declares, or every item when it has no such group. */
export function declaredItems<T extends { name: string }>(group: GroupView | null, items: readonly T[]): T[] {
  return group ? items.filter((item) => matchesEntry(group.entries, item.name)) : [...items]
}

/** The entries that the manifest declares and the reader did not find on disk. */
export function missingEntries(declared: readonly string[], present: readonly string[]): string[] {
  return declared.filter((entry) => !present.includes(stemOf(entry)) && !present.includes(entry))
}

/**
 * Whether a drawn item arrived since the last visit. The key goes back through
 * the manifest's own spelling of the entry, because that is how the worker
 * dated it.
 */
export function isNewEntry(
  newEntries: ReadonlySet<string> | undefined,
  groupKey: string,
  entries: readonly string[],
  name: string,
): boolean {
  if (!newEntries || newEntries.size === 0) return false
  const declared = entries.find((entry) => entry === name || stemOf(entry) === name)
  return declared !== undefined && newEntries.has(entryKey(groupKey, declared))
}

/**
 * The visit stamp that the markers are measured against. The stamp of a system
 * on screen is captured once for the whole visit, so the markers stay up while
 * the person looks, even after the door has recorded the visit. A system that
 * is only listed is measured against its stored stamp and captures nothing.
 */
export function seenAtForVisit(
  captured: Map<string, string | null>,
  stored: Readonly<Record<string, string>>,
  path: string,
  visiting: boolean,
): string | null {
  const held = captured.get(path)
  if (held !== undefined) return held
  const value = stored[path] ?? null
  if (visiting) captured.set(path, value)
  return value
}

// ── Previews ────────────────────────────────────────────────────────────────

/** The stage to draw for a mode: the one marked with it, else the first. */
export function representativeStage(stages: readonly Stage[], mode: Mode): Stage | null {
  if (stages.length === 0) return null
  return stages.find((stage) => stage.mode === mode) ?? stages[0] ?? null
}

/**
 * Remove a demo's prose captions (`<p class="demo-label">`). On a sheet of
 * specimens the rows are the statement, and a caption under each one turns a
 * page of components into a page of reading.
 */
export function stripDemoCaptions(html: string): string {
  return html.replace(/<p\b[^>]*class="[^"]*\bdemo-label\b[^"]*"[^>]*>[\s\S]*?<\/p\s*>/gi, '')
}

/** Remove `@import` rules, which the frame could not load anyway. */
export function stripCssImports(css: string): string {
  return css.replace(/@import\s+[^;]+;/gi, '')
}

/**
 * The style sheet that goes first in every preview's shadow root. `all:
 * initial` stops the door's own type and colour from reaching into the
 * preview, so a system is drawn in its own faces, as it was in a frame of its
 * own. The system's tokens and styles follow and win.
 */
export const PREVIEW_BASE_CSS = [
  ':host{all:initial;display:block}',
  '*,*::before,*::after{box-sizing:border-box}',
  '.preview-root{overflow-x:hidden}',
  '@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation-duration:0.01ms !important;animation-iteration-count:1 !important;transition-duration:0.01ms !important}}',
].join('\n')

/** The whole style sheet of one preview, in the order that the bundle's own page would have it. */
export function previewCss(tokensCss: string, inlineStyles: readonly string[], componentCss: string): string {
  return [PREVIEW_BASE_CSS, tokensCss, ...inlineStyles, componentCss]
    .map((block) => block.trim())
    .filter(Boolean)
    .map(stripCssImports)
    .join('\n')
}

/** Text that lands inside markup that the door composes. */
export function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** A value that lands inside an attribute that the door composes, or a style inside it. */
export function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;').replace(/[;{}]/g, '')
}

/** The glyph strip: every glyph in one wrapping row, each named on hover. */
export function glyphStripMarkup(glyphs: ReadonlyArray<{ name: string; svg: string }>): string {
  const cells = glyphs
    .map((glyph) => {
      const name = escapeAttribute(glyph.name)
      return `<span class="glyph-cell" role="img" title="${name}" aria-label="${name}">${glyph.svg}</span>`
    })
    .join('\n')
  return `<div class="glyph-strip">\n${cells}\n</div>`
}

export const GLYPH_STRIP_CSS = [
  '.preview-root{padding:var(--sem-space-2xl, 24px)}',
  '.glyph-strip{display:flex;flex-wrap:wrap;align-items:center;gap:var(--sem-space-3xl, 32px)}',
  '.glyph-cell{display:inline-flex;align-items:center;justify-content:center;',
  'width:var(--sem-size-control-md, 32px);height:var(--sem-size-control-md, 32px);',
  'color:var(--sem-color-text-default, currentColor)}',
  '.glyph-cell svg{display:block;width:var(--sem-icon-size-lg, 20px);height:var(--sem-icon-size-lg, 20px)}',
].join('')

/** A starting point's card: the system's name in its own face, over its own surface, with its palette below. */
export function cardMarkup(view: BundleView, mode: Mode): string {
  const ramp = view.specimen.ramp
    .slice(0, 12)
    .map((swatch) => `<span style="flex:1;background:${escapeAttribute(mode === 'dark' ? swatch.dark : swatch.light)}"></span>`)
    .join('')
  return `<div class="card"><div class="word">${escapeText(view.identity.name)}</div><div class="ramp">${ramp}</div></div>`
}

export function cardCss(view: BundleView): string {
  const family = view.specimen.fontFamilyUi
    ? `font-family:${escapeAttribute(view.specimen.fontFamilyUi)};`
    : 'font-family:var(--sem-font-family-ui, system-ui);'
  return [
    '.preview-root{height:100%}',
    '.card{height:100%;display:flex;flex-direction:column;justify-content:space-between;',
    'background:var(--sem-color-bg-surface, var(--sem-color-bg-app, transparent));',
    'color:var(--sem-color-text-default, var(--sem-color-text-primary, CanvasText));padding:14px}',
    `.word{${family}font-size:22px;line-height:1.1}`,
    '.ramp{display:flex;height:10px;border-radius:3px;overflow:hidden}',
  ].join('')
}
