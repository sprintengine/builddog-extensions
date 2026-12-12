// The reader: everything that the door draws of one bundle, in one call.
//
// It only reads. It never writes into the bundle and never runs the bundle's
// `scripts/*.mjs`. The one process that a read starts is a single `git log`,
// in entry-added-at.ts, which asks the repository when each entry arrived.
//
// What it hands the door is ready to draw in a shadow root: `:root`, `html`
// and `body` in the CSS are rewritten to `:host`, markup has its scripts,
// event handlers and outbound links removed, and assets inside the bundle are
// inlined as `data:` URLs.

import { readdir, stat } from 'node:fs/promises'
import { dirname, extname, join, resolve } from 'node:path'

import type {
  BundleIdentity,
  BundleManifest,
  BundleReadFailure,
  BundleReadResult,
  ComponentView,
  GlyphView,
  GroupView,
  PatternView,
  RampSwatch,
  SpecimenView,
  TokenFamiliesView,
  TokenView,
} from '../contract'
import {
  countDocListItems,
  extractBodyHtml,
  extractStages,
  extractStyleBlocks,
  parseComponentDoc,
  removeStyleBlocks,
  sentenceCaseLabel,
  stylesheetLinks,
} from './bundle-parse'
import { FileTooLarge, isInsideOrEqual, readConfined, realPathInside } from './confined'
import { resolveAddedAt } from './entry-added-at'
import { isSafeRelativePath, MANIFEST_FILENAME, parseManifest } from './manifest'
import { scopeCssToHost, stripActiveContent } from './scope'
import {
  emitTokensCss,
  parseTokenDocument,
  resolveAccentColor,
  resolveFontFamilies,
  resolveTokenScalar,
  resolveTokenValue,
} from './tokens-css'

const TOKENS_SOURCE = join('foundations', 'tokens.tokens.json')

/** The most text that one file of a bundle may hold. */
const MAX_TEXT_BYTES = 5 * 1024 * 1024

/**
 * The total bytes of assets inlined as `data:` URLs in one read. A bundle may
 * ship large images and fonts, and the whole view crosses to the door in one
 * answer. Running out is reported, because a preview that is missing its
 * assets otherwise looks like a broken component.
 */
const ASSET_BUDGET_BYTES = 4 * 1024 * 1024

/** The asset types worth inlining. Anything else is left out and reported. */
const INLINE_MIME_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
}

type Failure = { ok: false; reason: BundleReadFailure; path: string; message: string }

function failure(reason: BundleReadFailure, path: string, message: string): Failure {
  return { ok: false, reason, path, message }
}

function codeOf(error: unknown): string | null {
  return error !== null && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : null
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type Inliner = {
  inline(fromDir: string, ref: string): Promise<string | null>
  exhausted(): boolean
}

/**
 * Turns references inside the bundle into `data:` URLs within one budget, and
 * refuses any that lead out of the bundle, by path or through a link, as if
 * the file were missing.
 */
function createInliner(bundleDir: string): Inliner {
  let spent = 0
  let exhausted = false
  const cache = new Map<string, Promise<string | null>>()
  const read = async (fromDir: string, ref: string): Promise<string | null> => {
    const target = resolve(fromDir, ref)
    if (!isInsideOrEqual(bundleDir, target)) return null
    const mime = INLINE_MIME_TYPES[extname(target).toLowerCase()]
    if (!mime) return null
    const real = await realPathInside(bundleDir, target)
    if (!real) return null
    try {
      const bytes = await readConfined(real, ASSET_BUDGET_BYTES - spent)
      // Components are read side by side, so the budget is checked again once the bytes are in.
      if (spent + bytes.byteLength > ASSET_BUDGET_BYTES) throw new FileTooLarge('The asset budget ran out.')
      spent += bytes.byteLength
      return `data:${mime};base64,${bytes.toString('base64')}`
    } catch (error) {
      if (error instanceof FileTooLarge) exhausted = true
      return null
    }
  }
  return {
    inline(fromDir, ref) {
      const key = JSON.stringify([fromDir, ref])
      let value = cache.get(key)
      if (!value) {
        value = read(fromDir, ref)
        cache.set(key, value)
      }
      return value
    },
    exhausted: () => exhausted,
  }
}

const CSS_URL_PATTERN = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi
const ATTR_URL_PATTERN = /\b(src|href|poster)\s*=\s*("([^"]*)"|'([^']*)')/gi

function isExternalRef(ref: string): boolean {
  return /^(https?:|data:|blob:|mailto:|javascript:|#|\/\/)/i.test(ref) || ref.startsWith('/')
}

/** Inline the bundle-relative `url()`s of CSS; empty and report the rest. */
async function inlineCssUrls(css: string, fromDir: string, inliner: Inliner, unresolved: string[]): Promise<string> {
  let output = css
  for (const match of [...css.matchAll(CSS_URL_PATTERN)]) {
    const ref = (match[2] ?? '').trim()
    if (ref.startsWith('data:')) continue
    const inlined = isExternalRef(ref) ? null : await inliner.inline(fromDir, ref)
    if (!inlined) unresolved.push(ref)
    output = output.replace(match[0], inlined ? `url("${inlined}")` : 'url()')
  }
  return output
}

/** The same for markup attributes (`<img src>`, `<use href>`). */
async function inlineMarkupUrls(html: string, fromDir: string, inliner: Inliner, unresolved: string[]): Promise<string> {
  let output = html
  for (const match of [...html.matchAll(ATTR_URL_PATTERN)]) {
    const ref = (match[3] ?? match[4] ?? '').trim()
    if (!ref || ref.startsWith('#') || ref.startsWith('data:')) continue
    const inlined = isExternalRef(ref) ? null : await inliner.inline(fromDir, ref)
    if (!inlined) unresolved.push(ref)
    output = output.replace(match[0], `${match[1]}="${inlined ?? ''}"`)
  }
  return output
}

async function readDirNames(bundleDir: string, path: string): Promise<string[]> {
  const dir = await realPathInside(bundleDir, path)
  if (!dir) return []
  try {
    return (await readdir(dir)).filter((name) => !name.startsWith('.')).sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

async function readTextOrNull(bundleDir: string, path: string): Promise<string | null> {
  const real = await realPathInside(bundleDir, path)
  if (!real) return null
  try {
    return (await readConfined(real, MAX_TEXT_BYTES)).toString('utf8')
  } catch {
    return null
  }
}

/** Open a bundle's folder and its manifest, or say why it cannot be. */
async function openManifest(bundleDir: string): Promise<{ ok: true; manifest: BundleManifest } | Failure> {
  if (typeof bundleDir !== 'string' || bundleDir.trim().length === 0) {
    return failure('missing', String(bundleDir ?? ''), 'No design-system folder was given.')
  }
  try {
    if (!(await stat(bundleDir)).isDirectory()) return failure('missing', bundleDir, `This is not a folder: ${bundleDir}`)
  } catch (error) {
    const code = codeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return failure('missing', bundleDir, `That folder is no longer there: ${bundleDir}`)
    }
    return failure('unreadable', bundleDir, `Could not open ${bundleDir}: ${describe(error)}`)
  }

  let contents: string
  try {
    // A manifest that is a link out of the bundle is no manifest of it.
    const real = await realPathInside(bundleDir, join(bundleDir, MANIFEST_FILENAME))
    if (!real) {
      return failure('no-manifest', bundleDir, `That folder has no ${MANIFEST_FILENAME}, so it is not a design system.`)
    }
    contents = (await readConfined(real, MAX_TEXT_BYTES)).toString('utf8')
  } catch (error) {
    return failure('unreadable', bundleDir, `Could not read ${MANIFEST_FILENAME} in ${bundleDir}: ${describe(error)}`)
  }
  try {
    return { ok: true, manifest: parseManifest(contents) }
  } catch (error) {
    return failure('invalid-manifest', bundleDir, describe(error))
  }
}

async function readTokenDocument(bundleDir: string): Promise<Record<string, unknown> | null> {
  const contents = await readTextOrNull(bundleDir, join(bundleDir, TOKENS_SOURCE))
  return contents === null ? null : parseTokenDocument(contents)
}

function identityOf(bundleDir: string, manifest: BundleManifest, tokens: Record<string, unknown> | null): BundleIdentity {
  return {
    path: bundleDir,
    name: manifest.name,
    version: manifest.version,
    summary: manifest.summary,
    accent: {
      light: tokens ? resolveAccentColor(tokens, 'light') : null,
      dark: tokens ? resolveAccentColor(tokens, 'dark') : null,
    },
  }
}

/** A bundle's identity alone, for the rail: its manifest and its accent, and nothing else read. */
export async function readIdentity(
  bundleDir: string,
): Promise<{ ok: true; identity: BundleIdentity } | Failure> {
  const opened = await openManifest(bundleDir)
  if (!opened.ok) return opened
  return { ok: true, identity: identityOf(bundleDir, opened.manifest, await readTokenDocument(bundleDir)) }
}

/**
 * Read one bundle whole. A folder that cannot be read is a typed failure that
 * carries its path, so it never looks like a system with no components.
 */
export async function readBundle(bundleDir: string): Promise<BundleReadResult> {
  const opened = await openManifest(bundleDir)
  if (!opened.ok) return opened
  const { manifest } = opened

  // A bundle with a manifest and no tokens yet is being written, not broken.
  const tokens = await readTokenDocument(bundleDir)
  const inliner = createInliner(bundleDir)
  const [addedAt, components, patterns, glyphs] = await Promise.all([
    resolveAddedAt(bundleDir, manifest),
    readComponents(bundleDir, manifest, inliner),
    readPatterns(bundleDir, manifest, inliner),
    readGlyphs(bundleDir, manifest),
  ])

  return {
    ok: true,
    view: {
      identity: identityOf(bundleDir, manifest, tokens),
      manifest,
      specimen: buildSpecimen(tokens),
      groups: declaredGroups(manifest),
      components,
      patterns,
      glyphs,
      addedAt,
      assetBudgetExhausted: inliner.exhausted(),
    },
  }
}

function buildSpecimen(document: Record<string, unknown> | null): SpecimenView {
  if (!document) {
    return { tokensCss: '', ramp: [], fontFamilyUi: null, fontFamilyMono: null, tokens: emptyTokenFamilies(), problems: [] }
  }
  const { css, problems } = emitTokensCss(document, 'host')
  const families = resolveFontFamilies(document)
  return {
    tokensCss: css,
    ramp: buildRamp(document),
    fontFamilyUi: families.ui,
    fontFamilyMono: families.mono,
    tokens: {
      fontSize: tokenFamily(document, 'sem.font.size'),
      fontWeight: tokenFamily(document, 'sem.font.weight'),
      fontLine: tokenFamily(document, 'sem.font.line'),
      fontTracking: tokenFamily(document, 'sem.font.tracking'),
      space: tokenFamily(document, 'sem.space'),
      size: tokenFamily(document, 'sem.size.control'),
      radius: tokenFamily(document, 'sem.radius'),
      shadow: tokenFamily(document, 'sem.shadow'),
    },
    problems,
  }
}

function emptyTokenFamilies(): TokenFamiliesView {
  return { fontSize: [], fontWeight: [], fontLine: [], fontTracking: [], space: [], size: [], radius: [], shadow: [] }
}

/**
 * The leaf tokens directly under one prefix, in the document's order, each
 * resolved in both modes. Group metadata (`$type`, `$description`) is not a
 * token, and a value that the door could not safely put in a style is left out.
 */
function tokenFamily(document: Record<string, unknown>, prefix: string): TokenView[] {
  let node: unknown = document
  for (const segment of prefix.split('.')) {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return []
    node = (node as Record<string, unknown>)[segment]
  }
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return []
  const out: TokenView[] = []
  for (const key of Object.keys(node)) {
    if (key.startsWith('$')) continue
    const path = `${prefix}.${key}`
    const light = resolveTokenScalar(document, path, 'light')
    if (light === null || !isDrawableTokenValue(light)) continue
    const dark = resolveTokenScalar(document, path, 'dark')
    out.push({ path, light, dark: dark !== null && isDrawableTokenValue(dark) ? dark : light })
  }
  return out
}

/**
 * A token value that the door may put in a style attribute: numbers, units,
 * functions and separators, and never a `url(`, a quote, a semicolon or a brace.
 */
function isDrawableTokenValue(value: string): boolean {
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 300) return false
  if (/url\s*\(/i.test(trimmed)) return false
  return /^[-+0-9a-zA-Z.,%()/#\s]+$/.test(trimmed)
}

/** The specimen's colour bar: the colours of the `ref` tier, in the document's order. */
function buildRamp(document: Record<string, unknown>): RampSwatch[] {
  const swatches: RampSwatch[] = []
  const walk = (node: unknown, path: string[]): void => {
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return
    const record = node as Record<string, unknown>
    if ('$value' in record) {
      if (record.$type !== 'color') return
      const dotted = path.join('.')
      const light = resolveTokenValue(document, dotted, 'light')
      const dark = resolveTokenValue(document, dotted, 'dark')
      if (light) swatches.push({ path: dotted, light, dark: dark ?? light })
      return
    }
    for (const [key, child] of Object.entries(record)) walk(child, [...path, key])
  }
  if (document.ref) walk(document.ref, ['ref'])
  return swatches
}

/**
 * One section for each key of `contents` that is not empty, in the manifest's
 * order. `contents` is an open record, so a group that Design does not know
 * still has its section.
 */
function declaredGroups(manifest: BundleManifest): GroupView[] {
  const groups: GroupView[] = []
  for (const [key, value] of Object.entries(manifest.contents)) {
    if (!Array.isArray(value)) continue
    const entries = value.filter((entry): entry is string => typeof entry === 'string')
    if (entries.length === 0) continue
    groups.push({ key, label: sentenceCaseLabel(key), entries, count: entries.length })
  }
  return groups
}

function declared(manifest: BundleManifest, key: string): string[] {
  const value = manifest.contents[key]
  return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : []
}

/** Markup ready for a shadow root: its style blocks taken out, then everything active removed. */
function inertMarkup(html: string): string {
  return stripActiveContent(removeStyleBlocks(html))
}

async function readComponents(bundleDir: string, manifest: BundleManifest, inliner: Inliner): Promise<ComponentView[]> {
  const componentsDir = join(bundleDir, 'components')
  // The manifest says what the system holds, and the folder is only where the
  // files are: a component declared and absent is skipped, and one present and
  // undeclared is not shown.
  const present = new Set(await readDirNames(bundleDir, componentsDir))
  const names = declared(manifest, 'components').filter((name) => present.has(name) && isSafeRelativePath(name))
  return Promise.all(
    names.map(async (name): Promise<ComponentView> => {
      const dir = join(componentsDir, name)
      const unresolvedRefs: string[] = []
      const [rawHtml, rawCss, markdown] = await Promise.all([
        readTextOrNull(bundleDir, join(dir, 'component.html')),
        readTextOrNull(bundleDir, join(dir, 'component.css')),
        readTextOrNull(bundleDir, join(dir, 'component.md')),
      ])
      const css = scopeCssToHost(await inlineCssUrls(rawCss ?? '', dir, inliner, unresolvedRefs))
      const inlineStyles: string[] = []
      for (const block of extractStyleBlocks(rawHtml ?? '')) {
        inlineStyles.push(scopeCssToHost(await inlineCssUrls(block, dir, inliner, unresolvedRefs)))
      }
      // The `<link>` to `foundations/tokens.css` that every component.html
      // carries is not followed: the specimen's token CSS comes from the
      // source instead. It is removed with the other links, and it is not
      // reported, because nothing is missing.
      const body = await inlineMarkupUrls(extractBodyHtml(rawHtml ?? ''), dir, inliner, unresolvedRefs)
      const doc = markdown ? parseComponentDoc(markdown) : null
      return {
        name,
        css,
        inlineStyles,
        stages: extractStages(inertMarkup(body)),
        variantCount: countDocListItems(doc?.variants),
        stateCount: countDocListItems(doc?.states),
        doc,
        unresolvedRefs: [...new Set(unresolvedRefs)],
      }
    }),
  )
}

/**
 * The file that a pattern or glyph entry names. An entry may be a bare name
 * or a bundle-relative path (`patterns/sign-in.html`), with or without its
 * extension, and never a path that climbs out of the bundle.
 */
function entryFile(entry: string, group: string, extension: string): { name: string; file: string } | null {
  if (!isSafeRelativePath(entry)) return null
  const relative = entry.startsWith(`${group}/`) ? entry.slice(group.length + 1) : entry
  const file = relative.endsWith(extension) ? relative : `${relative}${extension}`
  return { name: relative.endsWith(extension) ? relative.slice(0, -extension.length) : relative, file }
}

async function readPatterns(bundleDir: string, manifest: BundleManifest, inliner: Inliner): Promise<PatternView[]> {
  const dir = join(bundleDir, 'patterns')
  const views: PatternView[] = []
  for (const entry of declared(manifest, 'patterns')) {
    const named = entryFile(entry, 'patterns', '.html')
    if (!named) continue
    const raw = await readTextOrNull(bundleDir, join(dir, named.file))
    if (raw === null) continue
    const unresolvedRefs: string[] = []
    const inlineStyles: string[] = []
    // A pattern links the stylesheets of the components that it uses. Those
    // inside the bundle are inlined, before its own style blocks as a page
    // would load them. The tokens are drawn from the source, as for a
    // component, so a link to `foundations/tokens.css` is not followed.
    for (const href of stylesheetLinks(raw)) {
      const path = isExternalRef(href) ? null : resolve(dir, href)
      if (path === join(bundleDir, 'foundations', 'tokens.css')) continue
      const css = path ? await readTextOrNull(bundleDir, path) : null
      if (path === null || css === null) {
        unresolvedRefs.push(href)
        continue
      }
      inlineStyles.push(scopeCssToHost(await inlineCssUrls(css, dirname(path), inliner, unresolvedRefs)))
    }
    for (const block of extractStyleBlocks(raw)) {
      inlineStyles.push(scopeCssToHost(await inlineCssUrls(block, dir, inliner, unresolvedRefs)))
    }
    const html = await inlineMarkupUrls(extractBodyHtml(raw), dir, inliner, unresolvedRefs)
    views.push({ name: named.name, html: inertMarkup(html), inlineStyles, unresolvedRefs: [...new Set(unresolvedRefs)] })
  }
  return views
}

async function readGlyphs(bundleDir: string, manifest: BundleManifest): Promise<GlyphView[]> {
  const dir = join(bundleDir, 'glyphs')
  const views: GlyphView[] = []
  for (const entry of declared(manifest, 'glyphs')) {
    const named = entryFile(entry, 'glyphs', '.svg')
    if (!named) continue
    const svg = await readTextOrNull(bundleDir, join(dir, named.file))
    if (svg === null) continue
    views.push({ name: named.name, svg: stripActiveContent(svg) })
  }
  return views
}
