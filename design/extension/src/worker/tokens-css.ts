// Reading a bundle's DTCG token document (`foundations/tokens.tokens.json`),
// which is the declared source of truth, rather than its generated
// `foundations/tokens.css`.
//
// Design never runs a bundle's `scripts/build-tokens.mjs`. If an author edited
// the token JSON without regenerating, reading `tokens.css` would draw stale
// values, so the reader reads the source.
//
// Two things live here: the resolution that the rail and the specimen need
// (walk the `ref` and `sem` tiers, follow `{dotted.path}` aliases, pick a
// mode), and `emitTokensCss`, the custom properties that previews draw
// against. `emitTokensCss` is a second copy of what the bundle's own
// `scripts/build-tokens.mjs` emits. It writes nothing. A test runs the
// template script over the example and checks that the two agree byte for
// byte in the `document` scope.

import { isRecord } from './manifest'

export type TokenMode = 'light' | 'dark'

const VENDOR_KEY = 'com.sprintengine'
/** A DTCG alias is a whole-value reference: `{ref.color.green-700}`. */
const ALIAS_PATTERN = /^\{([^{}]+)\}$/

function isLeaf(node: Record<string, unknown>): boolean {
  return '$value' in node
}

/**
 * The raw value that a leaf declares for one mode, else its `$value`. A token
 * that varies by mode declares `modes: { light, dark }` in its vendor
 * extension; a token with no `modes` is the same in both.
 */
function rawValueForMode(leaf: Record<string, unknown>, mode: TokenMode): unknown {
  const extensions = leaf.$extensions
  if (isRecord(extensions)) {
    const vendor = extensions[VENDOR_KEY]
    if (isRecord(vendor) && isRecord(vendor.modes)) {
      const declared = vendor.modes[mode]
      if (declared !== undefined) return declared
    }
  }
  return leaf.$value
}

function leafAt(document: Record<string, unknown>, path: string): Record<string, unknown> | null {
  let node: unknown = document
  for (const segment of path.split('.')) {
    if (!isRecord(node)) return null
    node = node[segment]
  }
  return isRecord(node) && isLeaf(node) ? node : null
}

/**
 * One token's value in one mode, with aliases followed. A chain that ends
 * nowhere, or loops, is null rather than the alias text.
 */
export function resolveTokenValue(document: unknown, path: string, mode: TokenMode): string | null {
  const raw = resolveTokenRaw(document, path, mode)
  return typeof raw === 'string' ? raw : null
}

/**
 * One token as printable text, numbers included: DTCG types a font weight and
 * a line height as numbers. A list (a font family) is still null.
 */
export function resolveTokenScalar(document: unknown, path: string, mode: TokenMode): string | null {
  const raw = resolveTokenRaw(document, path, mode)
  if (typeof raw === 'string') return raw
  return typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : null
}

function resolveTokenRaw(document: unknown, path: string, mode: TokenMode): unknown {
  if (!isRecord(document)) return null
  const seen = new Set<string>()
  let current = path
  for (;;) {
    if (seen.has(current)) return null
    seen.add(current)
    const leaf = leafAt(document, current)
    if (!leaf) return null
    const raw = rawValueForMode(leaf, mode)
    if (typeof raw !== 'string') return raw
    const alias = ALIAS_PATTERN.exec(raw.trim())
    if (!alias?.[1]) return raw
    current = alias[1].trim()
  }
}

/** The bundle's `sem.color.accent.primary` in one mode, or null when it has none that is a colour. */
export function resolveAccentColor(document: unknown, mode: TokenMode): string | null {
  const value = resolveTokenValue(document, 'sem.color.accent.primary', mode)
  return value !== null && isColorValue(value) ? value : null
}

/**
 * A colour that the door may paint with: a hex string, or an `rgb()`,
 * `rgba()`, `hsl()` or `hsla()` form. Token documents are someone else's
 * content, so anything else is refused.
 */
export function isColorValue(value: string): boolean {
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) return true
  return /^(rgb|rgba|hsl|hsla)\(\s*[0-9a-zA-Z.,%\s/-]+\)$/.test(trimmed)
}

/** The bundle's own interface and mono families as CSS family lists, or null when it declares none. */
export function resolveFontFamilies(document: unknown, mode: TokenMode = 'light'): { ui: string | null; mono: string | null } {
  return {
    ui: resolveFontFamily(document, 'sem.font.family.ui', mode),
    mono: resolveFontFamily(document, 'sem.font.family.mono', mode),
  }
}

function resolveFontFamily(document: unknown, path: string, mode: TokenMode): string | null {
  if (!isRecord(document)) return null
  const leaf = leafAt(document, path)
  if (!leaf) return null
  const raw = rawValueForMode(leaf, mode)
  if (typeof raw === 'string') return resolveTokenValue(document, path, mode)
  if (!Array.isArray(raw)) return null
  const families = raw.filter((entry): entry is string => typeof entry === 'string')
  if (families.length === 0) return null
  return families.map((family) => (/\s/.test(family) ? `"${family}"` : family)).join(', ')
}

/** Parse a token document, or null when it is not a JSON object. */
export function parseTokenDocument(contents: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(contents)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

// ── Emission ─────────────────────────────────────────────────────────────────
// In the `document` scope this is byte for byte what
// `assets/templates/scripts/build-tokens.mjs` writes: one custom property for
// each token (`--` and the path with `.` made `-`), `:root` with every token
// at its light value, `[data-mode="dark"]` with only the tokens whose dark
// value differs, aliases as `var(--target)`, and font family lists joined with
// commas, quoting names that hold a space.
//
// In the `host` scope the same properties go on `:host`, because every preview
// draws in a shadow root. The dark block matches a host that carries
// `data-mode="dark"`, and also an element inside the shadow root that does, as
// the dark stage of a component's demo does.

const EMIT_ALIAS_PATTERN = /^\{([a-z0-9.-]+)\}$/

type CollectedToken = { path: string; node: Record<string, unknown> }

function collectTokens(node: unknown, path: string[], out: CollectedToken[]): CollectedToken[] {
  if (!isRecord(node)) return out
  if ('$value' in node) {
    out.push({ path: path.join('.'), node })
    return out
  }
  for (const [key, child] of Object.entries(node)) collectTokens(child, [...path, key], out)
  return out
}

function cssVariableName(tokenPath: string): string {
  return `--${tokenPath.replace(/\./g, '-')}`
}

function modesOf(token: CollectedToken): Record<string, unknown> | null {
  const extensions = token.node.$extensions
  if (!isRecord(extensions)) return null
  const vendor = extensions[VENDOR_KEY]
  if (!isRecord(vendor)) return null
  return isRecord(vendor.modes) ? vendor.modes : null
}

export type EmitTokensCssResult = {
  css: string
  /** Tokens that the bundle's own generator would refuse. Each one is skipped, and the rest still emit. */
  problems: string[]
}

export type TokenScope = 'document' | 'host'

const DOCUMENT_HEADER = `/* GENERATED FILE — do not edit by hand.
 * Derived from foundations/tokens.tokens.json by scripts/build-tokens.mjs.
 * Emission contract: USAGE.md ("Derived files") and design-system.json.
 * :root carries the light (default) mode; [data-mode="dark"] overrides the
 * tokens whose values differ in dark mode. */
:root {
`

const HOST_HEADER = `/* Derived from foundations/tokens.tokens.json by Design, for previews in a shadow root.
 * :host carries the light (default) mode; a dark host, or an element marked
 * data-mode="dark", overrides the tokens whose values differ in dark mode. */
:host {
`

/**
 * The token document as CSS custom properties. Unlike the bundle's generator
 * this never throws and never writes: a token that the generator would refuse
 * is left out and named in `problems`.
 */
export function emitTokensCss(document: unknown, scope: TokenScope = 'document'): EmitTokensCssResult {
  const problems: string[] = []
  const tokens = collectTokens(document, [], [])
  if (tokens.length === 0) return { css: '', problems: ['foundations/tokens.tokens.json contains no tokens'] }
  const tokenPaths = new Set(tokens.map((token) => token.path))

  const emitValue = (tokenPath: string, value: unknown): string | null => {
    if (typeof value === 'string') {
      const alias = EMIT_ALIAS_PATTERN.exec(value)
      if (alias?.[1]) {
        if (!tokenPaths.has(alias[1])) {
          problems.push(`${tokenPath}: alias ${value} resolves to no token`)
          return null
        }
        return `var(${cssVariableName(alias[1])})`
      }
      return value
    }
    if (typeof value === 'number') return String(value)
    if (Array.isArray(value)) {
      const parts: string[] = []
      for (const item of value) {
        if (typeof item !== 'string') {
          problems.push(`${tokenPath}: fontFamily entries must be strings`)
          return null
        }
        parts.push(/\s/.test(item) ? `"${item}"` : item)
      }
      return parts.join(', ')
    }
    problems.push(`${tokenPath}: unsupported $value form`)
    return null
  }

  const darkOverrides: Array<{ token: CollectedToken; darkValue: unknown }> = []
  for (const token of tokens) {
    if (typeof token.node.$type !== 'string' || token.node.$type.length === 0) {
      problems.push(`${token.path}: missing explicit $type`)
    }
    if (token.node.$value === undefined) problems.push(`${token.path}: missing $value`)
    const modes = modesOf(token)
    if (!modes) continue
    if (!('light' in modes) || !('dark' in modes)) {
      problems.push(`${token.path}: modes must declare exactly light and dark`)
      continue
    }
    if (JSON.stringify(modes.light) !== JSON.stringify(token.node.$value)) {
      problems.push(`${token.path}: modes.light must equal $value (light is the default mode)`)
    }
    if (JSON.stringify(modes.dark) !== JSON.stringify(modes.light)) {
      darkOverrides.push({ token, darkValue: modes.dark })
    }
  }

  let css = scope === 'host' ? HOST_HEADER : DOCUMENT_HEADER
  for (const token of tokens) {
    const value = emitValue(token.path, token.node.$value)
    if (value === null) continue
    css += `  ${cssVariableName(token.path)}: ${value};\n`
  }
  css += scope === 'host' ? '}\n:host([data-mode="dark"]), [data-mode="dark"] {\n' : '}\n[data-mode="dark"] {\n'
  for (const { token, darkValue } of darkOverrides) {
    const value = emitValue(token.path, darkValue)
    if (value === null) continue
    css += `  ${cssVariableName(token.path)}: ${value};\n`
  }
  css += '}\n'
  return { css, problems }
}
