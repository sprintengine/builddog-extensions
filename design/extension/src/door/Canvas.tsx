// The canvas for one design system: six tabs and the specimen sheet. A
// specimen is the name, the "New" mark and the live demo, and nothing else. The
// token tabs print token paths and draw each value, and hovering a drawing
// names it.

import type { BundleView, ComponentView, TokenView } from '../contract'
// biome-ignore lint/correctness/noUnusedImports: classic JSX compiles to h() and Fragment, which the linter does not count as uses.
import { type ComponentChildren, h, useMemo } from './h'
import { Preview } from './Preview'
import {
  GLYPH_STRIP_CSS,
  type Mode,
  type TabId,
  canvasTabs,
  declaredItems,
  glyphStripMarkup,
  groupOf,
  isNewEntry,
  missingEntries,
  pageWindow,
  previewCss,
  rampFamily,
  representativeStage,
  resolveTab,
  stripDemoCaptions,
  tokenFamilies,
} from './state'
import { words } from './words'

export function Canvas({
  view,
  mode,
  newEntries,
  tab,
  onTab,
  pages,
  onPage,
}: {
  view: BundleView
  mode: Mode
  /** The entry keys that arrived since the person last looked at this system. */
  newEntries: ReadonlySet<string> | undefined
  tab: TabId | null
  onTab: (tab: TabId) => void
  pages: Readonly<Partial<Record<TabId, number>>>
  onPage: (tab: TabId, page: number) => void
}) {
  const items = useMemo(() => canvasTabs(view), [view])
  const active = resolveTab(items, tab)

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const index = items.findIndex((item) => item.id === active)
    const next = items[(index + (event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length]
    if (!next) return
    event.preventDefault()
    onTab(next.id)
    const button = (event.currentTarget as HTMLElement).querySelector<HTMLElement>(`[data-tab="${next.id}"]`)
    button?.focus()
  }

  return (
    <div className="dz-main">
      {items.length > 0 ? (
        <div className="dz-tabs" role="tablist" aria-label={words.contents(view.identity.name)} onKeyDown={onKeyDown}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              className="dz-tab"
              data-tab={item.id}
              aria-selected={item.id === active ? 'true' : 'false'}
              tabIndex={item.id === active ? 0 : -1}
              onClick={() => onTab(item.id)}
            >
              {item.label}
              <span className="dz-tab-count">{item.count}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="dz-scroll">
        {view.specimen.problems.length > 0 ? (
          <p className="dz-note" title={view.specimen.problems.join('\n')}>
            {words.tokensCouldNotBeRead(view.specimen.problems.length)}
          </p>
        ) : null}
        {view.assetBudgetExhausted ? <p className="dz-note">{words.someAssetsWereTooLarge}</p> : null}
        {active ? (
          <div role="tabpanel" className="dz-panel">
            <Panel tab={active} view={view} mode={mode} newEntries={newEntries} page={pages[active] ?? 1} onPage={onPage} />
          </div>
        ) : (
          <p className="dz-note">{words.thisSystemDeclaresNothing}</p>
        )}
      </div>
    </div>
  )
}

function Panel({
  tab,
  view,
  mode,
  newEntries,
  page,
  onPage,
}: {
  tab: TabId
  view: BundleView
  mode: Mode
  newEntries: ReadonlySet<string> | undefined
  page: number
  onPage: (tab: TabId, page: number) => void
}) {
  switch (tab) {
    case 'colour':
      return <ColourPanel view={view} mode={mode} />
    case 'type':
      return <TypePanel view={view} />
    case 'spacing':
      return <SpacingPanel view={view} mode={mode} />
    case 'glyphs':
      return <GlyphStrip view={view} mode={mode} />
    case 'patterns':
      return <PatternsPanel view={view} mode={mode} newEntries={newEntries} page={page} onPage={onPage} />
    default:
      return <ComponentsPanel view={view} mode={mode} newEntries={newEntries} page={page} onPage={onPage} />
  }
}

function Section({
  title,
  count,
  isNew,
  children,
}: {
  title: string
  count?: number
  isNew?: boolean
  children: ComponentChildren
}) {
  return (
    <section className="dz-section">
      <div className="dz-section-head">
        <h3 className="dz-section-title">{title}</h3>
        {count !== undefined ? <span className="dz-section-count">{count}</span> : null}
        {isNew ? <span className="dz-new-mark">{words.newMark}</span> : null}
      </div>
      {children}
    </section>
  )
}

// ── Components and patterns ─────────────────────────────────────────────────

function ComponentsPanel({
  view,
  mode,
  newEntries,
  page,
  onPage,
}: {
  view: BundleView
  mode: Mode
  newEntries: ReadonlySet<string> | undefined
  page: number
  onPage: (tab: TabId, page: number) => void
}) {
  const group = groupOf(view, 'components')
  const drawn = useMemo(() => declaredItems(group, view.components), [group, view.components])
  const range = pageWindow(drawn.length, page)
  return (
    <div>
      {drawn.slice(range.from, range.to).map((component) => (
        <ComponentSpecimen
          key={component.name}
          component={component}
          tokensCss={view.specimen.tokensCss}
          mode={mode}
          isNew={isNewEntry(newEntries, 'components', group?.entries ?? [], component.name)}
        />
      ))}
      <Missing declared={group?.entries ?? []} present={drawn.map((component) => component.name)} />
      <Pager tab="components" noun={words.components} name={view.identity.name} total={drawn.length} page={page} onPage={onPage} />
    </div>
  )
}

function ComponentSpecimen({
  component,
  tokensCss,
  mode,
  isNew,
}: {
  component: ComponentView
  tokensCss: string
  mode: Mode
  isNew: boolean
}) {
  const stage = representativeStage(component.stages, mode)
  const css = useMemo(
    () => previewCss(tokensCss, component.inlineStyles, component.css),
    [tokensCss, component.inlineStyles, component.css],
  )
  const html = useMemo(() => stripDemoCaptions(stage?.html ?? ''), [stage?.html])
  return (
    <Section title={component.name} isNew={isNew}>
      {stage ? (
        <Preview css={css} html={html} mode={mode} className="dz-stage" />
      ) : (
        <p className="dz-muted">{words.noPreviewInThisComponent}</p>
      )}
      {component.unresolvedRefs.length > 0 ? (
        <p className="dz-muted" title={component.unresolvedRefs.join('\n')}>
          {words.referencesCouldNotBeLoaded(component.unresolvedRefs.length)}
        </p>
      ) : null}
    </Section>
  )
}

function PatternsPanel({
  view,
  mode,
  newEntries,
  page,
  onPage,
}: {
  view: BundleView
  mode: Mode
  newEntries: ReadonlySet<string> | undefined
  page: number
  onPage: (tab: TabId, page: number) => void
}) {
  const group = groupOf(view, 'patterns')
  const drawn = useMemo(() => declaredItems(group, view.patterns), [group, view.patterns])
  const range = pageWindow(drawn.length, page)
  return (
    <div>
      {drawn.slice(range.from, range.to).map((pattern) => (
        <Section
          key={pattern.name}
          title={pattern.name}
          isNew={isNewEntry(newEntries, 'patterns', group?.entries ?? [], pattern.name)}
        >
          <Preview
            css={previewCss(view.specimen.tokensCss, pattern.inlineStyles, '')}
            html={stripDemoCaptions(pattern.html)}
            mode={mode}
            className="dz-stage"
          />
          {pattern.unresolvedRefs.length > 0 ? (
            <p className="dz-muted" title={pattern.unresolvedRefs.join('\n')}>
              {words.referencesCouldNotBeLoaded(pattern.unresolvedRefs.length)}
            </p>
          ) : null}
        </Section>
      ))}
      <Missing declared={group?.entries ?? []} present={drawn.map((pattern) => pattern.name)} />
      <Pager tab="patterns" noun={words.patterns} name={view.identity.name} total={drawn.length} page={page} onPage={onPage} />
    </div>
  )
}

/** The foot of a paged tab: where the person is, in words, and the way to the pages either side. */
function Pager({
  tab,
  noun,
  name,
  total,
  page,
  onPage,
}: {
  tab: TabId
  noun: string
  name: string
  total: number
  page: number
  onPage: (tab: TabId, page: number) => void
}) {
  const range = pageWindow(total, page)
  if (range.pageCount <= 1) return null
  return (
    <nav className="dz-pager" aria-label={words.pagesOf(noun, name)}>
      <span>{words.showingOf(range.from + 1, range.to, total)}</span>
      <button type="button" className="se-button" disabled={range.page <= 1} onClick={() => onPage(tab, range.page - 1)}>
        {words.previous}
      </button>
      <button
        type="button"
        className="se-button"
        disabled={range.page >= range.pageCount}
        onClick={() => onPage(tab, range.page + 1)}
      >
        {words.next}
      </button>
    </nav>
  )
}

/** Entries that the manifest declares and the folder does not hold, named rather than dropped. */
function Missing({ declared, present }: { declared: readonly string[]; present: readonly string[] }) {
  const missing = missingEntries(declared, present)
  if (missing.length === 0) return null
  return <p className="dz-muted">{words.declaredButNotOnDisk(missing.length, missing.join(', '))}</p>
}

// ── Glyphs ──────────────────────────────────────────────────────────────────

/** Every glyph at once, in one strip, each named on hover rather than printed. */
function GlyphStrip({ view, mode }: { view: BundleView; mode: Mode }) {
  const group = groupOf(view, 'glyphs')
  const drawn = useMemo(() => declaredItems(group, view.glyphs), [group, view.glyphs])
  const css = useMemo(() => previewCss(view.specimen.tokensCss, [], GLYPH_STRIP_CSS), [view.specimen.tokensCss])
  const html = useMemo(() => glyphStripMarkup(drawn), [drawn])
  return (
    <div className="dz-section">
      <Preview css={css} html={html} mode={mode} className="dz-stage" />
      <Missing declared={group?.entries ?? []} present={drawn.map((glyph) => glyph.name)} />
    </div>
  )
}

// ── The token tabs ──────────────────────────────────────────────────────────

/** The colours as rows: the swatch, and the token's path. The swatch is the value. */
function ColourPanel({ view, mode }: { view: BundleView; mode: Mode }) {
  const families = useMemo(() => {
    const out: Array<{ name: string; swatches: BundleView['specimen']['ramp'] }> = []
    for (const swatch of view.specimen.ramp) {
      const name = rampFamily(swatch.path)
      const found = out.find((family) => family.name === name)
      if (found) found.swatches.push(swatch)
      else out.push({ name, swatches: [swatch] })
    }
    return out
  }, [view.specimen.ramp])
  return (
    <div>
      {families.map((family) => (
        <Section key={family.name} title={family.name} count={family.swatches.length}>
          {family.swatches.map((swatch) => (
            <div key={swatch.path} className="dz-token-row">
              <span
                role="img"
                aria-label={swatch.path}
                title={swatch.path}
                className="dz-swatch"
                style={{ background: mode === 'dark' ? swatch.dark : swatch.light }}
              />
              <span className="dz-token-name">{swatch.path}</span>
            </div>
          ))}
        </Section>
      ))}
    </div>
  )
}

/** The type tab: each row sets its own token's path in its own step. */
function TypePanel({ view }: { view: BundleView }) {
  const tokens = tokenFamilies(view)
  return (
    <div>
      <TokenSection title={words.size} tokens={tokens.fontSize}>
        {(token) => <span style={{ fontSize: token.light, lineHeight: 1.4 }}>{token.path}</span>}
      </TokenSection>
      <TokenSection title={words.weight} tokens={tokens.fontWeight}>
        {(token) => <span style={{ fontWeight: token.light }}>{token.path}</span>}
      </TokenSection>
      <TokenSection title={words.lineHeight} tokens={tokens.fontLine}>
        {(token) => (
          // Leading only shows between lines, so the path is set three times and wraps.
          <span className="dz-leading" style={{ lineHeight: token.light }}>
            {`${token.path} ${token.path} ${token.path}`}
          </span>
        )}
      </TokenSection>
      <TokenSection title={words.tracking} tokens={tokens.fontTracking}>
        {(token) => <span style={{ letterSpacing: token.light }}>{token.path}</span>}
      </TokenSection>
    </div>
  )
}

/** The spacing tab: the shape drawn at the token's value, and the path. */
function SpacingPanel({ view, mode }: { view: BundleView; mode: Mode }) {
  const tokens = tokenFamilies(view)
  const shape = (token: TokenView, className: string, style: Record<string, string>) => (
    <div key={token.path} className="dz-token-row">
      <span role="img" aria-label={token.path} title={token.path} className={className} style={style} />
      <span className="dz-token-name">{token.path}</span>
    </div>
  )
  return (
    <div>
      {tokens.space.length > 0 ? (
        <Section title={words.space} count={tokens.space.length}>
          {tokens.space.map((token) => shape(token, 'dz-space', { width: token[mode], height: token[mode] }))}
        </Section>
      ) : null}
      {tokens.size.length > 0 ? (
        <Section title={words.size} count={tokens.size.length}>
          {tokens.size.map((token) => shape(token, 'dz-size', { height: token[mode] }))}
        </Section>
      ) : null}
      {tokens.radius.length > 0 ? (
        <Section title={words.radius} count={tokens.radius.length}>
          {tokens.radius.map((token) => shape(token, 'dz-radius', { borderRadius: token[mode] }))}
        </Section>
      ) : null}
      {tokens.shadow.length > 0 ? (
        <Section title={words.shadow} count={tokens.shadow.length}>
          {tokens.shadow.map((token) => shape(token, 'dz-shadow', { boxShadow: token[mode] }))}
        </Section>
      ) : null}
    </div>
  )
}

function TokenSection({
  title,
  tokens,
  children,
}: {
  title: string
  tokens: readonly TokenView[]
  children: (token: TokenView) => ComponentChildren
}) {
  if (tokens.length === 0) return null
  return (
    <Section title={title} count={tokens.length}>
      {tokens.map((token) => (
        <div key={token.path} className="dz-token-row" title={token.path}>
          {children(token)}
        </div>
      ))}
    </Section>
  )
}
