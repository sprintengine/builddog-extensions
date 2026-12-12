// The methods that the worker serves and the door calls, and the shapes they
// carry. The worker and the door both import this file, so it uses nothing
// that only Node has. Every path is an absolute path on the machine that runs
// the worker, as that machine names it.

// ── A bundle, as the reader makes it ────────────────────────────────────────

/**
 * Why a design-system folder could not be read. A folder that cannot be read
 * never looks like a system with no components: the rail says which case it is.
 */
export type BundleReadFailure =
  /** The path is gone, or is not a folder. */
  | 'missing'
  /** The folder holds no `design-system.json`. */
  | 'no-manifest'
  /** The manifest is there and does not parse against schema 1. */
  | 'invalid-manifest'
  /** Permission was refused, or reading failed. */
  | 'unreadable'

export interface BundleContents extends Record<string, unknown> {
  foundations: string[]
  components: string[]
  patterns: string[]
  glyphs: string[]
  assets: string[]
}

export interface BundleProvenance extends Record<string, unknown> {
  authoredBy?: string | null
  sourceLibraryId?: string | null
  sourceLibraryVersion?: string | null
  releasedAt?: string | null
  attachedAt?: string | null
}

/** `design-system.json`, schema 1. */
export interface BundleManifest extends Record<string, unknown> {
  schemaVersion: number
  name: string
  version: string
  summary: string
  modes: string[]
  namingGrammar: Record<string, string>
  contents: BundleContents
  derived: Record<string, string>
  provenance: BundleProvenance
}

/** A bundle's identity, as a rail row shows it. */
export interface BundleIdentity {
  /** The bundle folder's absolute path. */
  path: string
  name: string
  version: string
  summary: string
  /** The bundle's own `sem.color.accent.primary` in each mode, or null when it has none. */
  accent: { light: string | null; dark: string | null }
}

/** One swatch of the specimen's colour bar. */
export interface RampSwatch {
  /** Dotted token path, such as `ref.color.green.600`. */
  path: string
  light: string
  dark: string
}

/** One resolved token in each mode. A token with no dark value repeats its light one. */
export interface TokenView {
  path: string
  light: string
  dark: string
}

/** The `sem` families that the Type and Spacing tabs draw, each in the token document's order. */
export interface TokenFamiliesView {
  fontSize: TokenView[]
  fontWeight: TokenView[]
  fontLine: TokenView[]
  fontTracking: TokenView[]
  space: TokenView[]
  size: TokenView[]
  radius: TokenView[]
  shadow: TokenView[]
}

export interface SpecimenView {
  /**
   * The token custom properties for both modes, emitted from the token source.
   * Its selectors are `:host` and `:host([data-mode="dark"])`, because every
   * preview is drawn in a shadow root.
   */
  tokensCss: string
  ramp: RampSwatch[]
  /** The bundle's own faces, or null to fall back to the door's. */
  fontFamilyUi: string | null
  fontFamilyMono: string | null
  tokens: TokenFamiliesView
  /** Problems with the tokens, said rather than swallowed. */
  problems: string[]
}

/** `component.md`'s five fixed sections, as written. */
export interface ComponentDoc {
  anatomy: string
  variants: string
  states: string
  usage: string
  accessibility: string
}

/** One top-level stage of a component's demo document. */
export interface Stage {
  /** The stage's `data-mode`, when it has one. */
  mode: string | null
  /** Its markup, with scripts, event handler attributes and `javascript:` links removed. */
  html: string
}

export interface ComponentView {
  /** The folder's name under `components/`. */
  name: string
  /** `component.css`, with bundle-relative `url()`s inlined and `:root` and `body` rewritten to `:host`. */
  css: string
  /** The `<style>` blocks of `component.html`, rewritten the same way. */
  inlineStyles: string[]
  stages: Stage[]
  variantCount: number | null
  stateCount: number | null
  doc: ComponentDoc | null
  /** Bundle-relative references that could not be inlined. */
  unresolvedRefs: string[]
}

export interface PatternView {
  name: string
  html: string
  inlineStyles: string[]
  unresolvedRefs: string[]
}

export interface GlyphView {
  name: string
  svg: string
}

/** One section of the canvas, for one key of `manifest.contents`. */
export interface GroupView {
  key: string
  label: string
  entries: string[]
  count: number
}

export interface BundleView {
  identity: BundleIdentity
  manifest: BundleManifest
  specimen: SpecimenView
  groups: GroupView[]
  components: ComponentView[]
  patterns: PatternView[]
  glyphs: GlyphView[]
  /** When each entry arrived (`entryKey(group, entry)` to an ISO date), from git or the file's birth time. Sparse. */
  addedAt: Record<string, string>
  /** True when the inlining budget ran out, so some references were dropped for size. */
  assetBudgetExhausted: boolean
}

export type BundleReadResult =
  | { ok: true; view: BundleView }
  | { ok: false; reason: BundleReadFailure; path: string; message: string }

// ── The rail: projects that hold a design system ────────────────────────────

/** One repository (or plain folder) that the server knows as a project. */
export interface ProjectRow {
  /** The folder that the row stands for: the repository's main checkout, or the project's own folder. */
  root: string
  /** The project's name, as BuildDog shows it. */
  name: string
  /**
   * The design system in this project: `<root>/design-system/` when it holds a
   * `design-system.json`, else `<root>` itself when the project is a design
   * system kept in its own repository. Null when it holds none.
   */
  system: {
    path: string
    /** False when the system sits at the root: such a project cannot be given another, nor have it removed. */
    attached: boolean
    identity: BundleIdentity | null
    failure: { reason: BundleReadFailure; message: string } | null
  } | null
}

export interface ListResult {
  projects: ProjectRow[]
}

// ── Starting points for adding a system ─────────────────────────────────────

/** What a new system in a project starts from. */
export type StartingPoint =
  /** The example system that ships with the extension. */
  | { kind: 'example' }
  /** An empty system: the layout and the governance files, no authored content. */
  | { kind: 'empty' }
  /** A copy of a system that the rail lists, by its folder. */
  | { kind: 'system'; path: string }

export interface AddParams {
  /** The project's `root`, as `systems.list` gave it. */
  root: string
  from: StartingPoint
  /** Replace the project's own system, which must exist. Without it a project that has one is refused `conflict`. */
  replace?: boolean
  /** For an empty system: its name and what it is for. */
  name?: string
  summary?: string
}

export type AddResult =
  | { ok: true; path: string; name: string; version: string }
  | { ok: false; stage: 'request' | 'source' | 'target' | 'conflict' | 'copy'; message: string }

export type RemoveResult = { ok: true; removed: boolean } | { ok: false; message: string }

// ── The methods ─────────────────────────────────────────────────────────────

export type DesignMethods = {
  /** Every project that holds a design system, and every other project as a place to add one. */
  'systems.list': { access: 'read'; params: Record<string, never>; result: ListResult }
  /** One system, read whole. `path` must be a system that `systems.list` lists, or the example. */
  'systems.read': { access: 'read'; params: { path: string }; result: BundleReadResult }
  /** The example system, read whole, for the create screen's preview. */
  'systems.example': { access: 'read'; params: Record<string, never>; result: BundleReadResult }
  'systems.add': { access: 'operate'; params: AddParams; result: AddResult }
  'systems.remove': { access: 'operate'; params: { root: string }; result: RemoveResult }
  /** When the person last looked at each system, by its path, as ISO dates. */
  'systems.seen': { access: 'read'; params: Record<string, never>; result: { seen: Record<string, string> } }
  'systems.markSeen': { access: 'operate'; params: { path: string }; result: { seenAt: string } }
}

/** The key that an entry is known by in `addedAt`: its group and the entry as the manifest writes it. */
export function entryKey(groupKey: string, entry: string): string {
  return `${groupKey}:${entry}`
}
