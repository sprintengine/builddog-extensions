// The door's pure rules: the rail, the add screen's choices, the canvas's tabs
// and pages, the "new" markers and how a preview's markup is prepared.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BundleView, ProjectRow } from '../extension/src/contract'
import {
  addTargets,
  canvasTabs,
  cardMarkup,
  defaultTarget,
  failureLine,
  glyphStripMarkup,
  isNewEntry,
  keepSelection,
  missingEntries,
  pageWindow,
  previewCss,
  railEntries,
  railLine,
  railMatches,
  railTitle,
  rampFamily,
  representativeStage,
  resolveTab,
  seenAtForVisit,
  startChoices,
  stripDemoCaptions,
} from '../extension/src/door/state'

function project(name: string, system: Partial<NonNullable<ProjectRow['system']>> | null = {}): ProjectRow {
  const root = `/work/${name}`
  return {
    root,
    name,
    system:
      system === null
        ? null
        : {
            path: `${root}/design-system`,
            attached: true,
            identity: {
              path: `${root}/design-system`,
              name: `${name} system`,
              version: '2.4.0',
              summary: 'The in-house system.',
              accent: { light: '#2f6a4a', dark: '#4daf7d' },
            },
            failure: null,
            ...system,
          },
  }
}

function view(overrides: Partial<BundleView> = {}): BundleView {
  const base: BundleView = {
    identity: { path: '/work/a/design-system', name: 'Brand', version: '1.0.0', summary: '', accent: { light: null, dark: null } },
    manifest: {} as BundleView['manifest'],
    specimen: {
      tokensCss: ':host{--sem-color-text-default:#111}',
      ramp: [],
      fontFamilyUi: null,
      fontFamilyMono: null,
      tokens: { fontSize: [], fontWeight: [], fontLine: [], fontTracking: [], space: [], size: [], radius: [], shadow: [] },
      problems: [],
    },
    groups: [],
    components: [],
    patterns: [],
    glyphs: [],
    addedAt: {},
    assetBudgetExhausted: false,
  }
  return { ...base, ...overrides }
}

// ── The rail ────────────────────────────────────────────────────────────────

test('the rail lists only the projects that hold a system', () => {
  const entries = railEntries([project('brand'), project('app', null), project('docs')])
  assert.deepEqual(
    entries.map((entry) => entry.project.name),
    ['brand', 'docs'],
  )
  assert.equal(entries[0]?.id, '/work/brand/design-system')
})

test('a row names the system and its project, and a broken row says what is wrong with its path', () => {
  const [readable] = railEntries([project('brand')])
  assert.ok(readable)
  assert.equal(railTitle(readable), 'brand system')
  assert.equal(railLine(readable), 'brand · 2.4.0')

  const [broken] = railEntries([
    project('gone', { identity: null, failure: { reason: 'missing', message: 'gone' } }),
  ])
  assert.ok(broken)
  assert.equal(railTitle(broken), 'gone')
  assert.match(railLine(broken), /\/work\/gone\/design-system/)
})

test('a read that fails later marks the row broken', () => {
  const [entry] = railEntries([project('brand')], { '/work/brand/design-system': 'invalid-manifest' })
  assert.equal(entry?.failure?.reason, 'invalid-manifest')
})

test('every failure names its own kind and its path', () => {
  const kinds = ['missing', 'no-manifest', 'invalid-manifest', 'unreadable'] as const
  const lines = kinds.map((kind) => failureLine(kind, '/work/gone'))
  assert.equal(new Set(lines).size, kinds.length)
  for (const line of lines) assert.ok(line.includes('/work/gone'), line)
})

test('search matches the name, the summary, the project and the folder, and finds a broken row by its path', () => {
  const [readable] = railEntries([project('brand')])
  assert.ok(readable)
  assert.equal(railMatches(readable, 'BRAND SYS'), true)
  assert.equal(railMatches(readable, 'in-house'), true)
  assert.equal(railMatches(readable, '/work/brand'), true)
  assert.equal(railMatches(readable, 'nothing'), false)
  const [broken] = railEntries([project('gone', { identity: null, failure: { reason: 'missing', message: '' } })])
  assert.ok(broken)
  assert.equal(railMatches(broken, 'gone/design'), true)
})

test('the selection stays while its row is listed, and falls to the first row otherwise', () => {
  const entries = railEntries([project('a'), project('b')])
  assert.equal(keepSelection(entries, '/work/b/design-system'), '/work/b/design-system')
  assert.equal(keepSelection(entries, '/work/c/design-system'), '/work/a/design-system')
  assert.equal(keepSelection([], '/work/a/design-system'), null)
})

// ── Adding a system ─────────────────────────────────────────────────────────

test('a system can be added to a project with none, or replace an attached one, but never one at the root', () => {
  const projects = [project('a'), project('b', null), project('own', { path: '/work/own', attached: false })]
  assert.deepEqual(
    addTargets(projects).map((row) => row.name),
    ['a', 'b'],
  )
})

test('the add screen starts on the project asked for, else the first that has no system', () => {
  const targets = addTargets([project('a'), project('b', null)])
  assert.equal(defaultTarget(targets, '/work/a'), '/work/a')
  assert.equal(defaultTarget(targets, null), '/work/b')
  assert.equal(defaultTarget(targets, '/work/missing'), '/work/b')
  assert.equal(defaultTarget([], null), null)
})

test('the starting points are the example, the readable listed systems apart from the target own, and empty', () => {
  const brand = project('brand')
  const entries = railEntries([
    brand,
    project('docs'),
    project('gone', { identity: null, failure: { reason: 'missing', message: '' } }),
  ])
  assert.deepEqual(
    startChoices(entries, brand).map((choice) => choice.key),
    ['example', 'system:/work/docs/design-system', 'empty'],
  )
  assert.deepEqual(
    startChoices(entries, project('new', null)).map((choice) => choice.from.kind),
    ['example', 'system', 'system', 'empty'],
  )
})

// ── The canvas ──────────────────────────────────────────────────────────────

test('the canvas has a tab only for what the system holds, in a fixed order, and opens on the components', () => {
  const full = view({
    specimen: {
      ...view().specimen,
      ramp: [{ path: 'ref.color.green.600', light: '#0a0', dark: '#0b0' }],
      tokens: { ...view().specimen.tokens, fontSize: [{ path: 'sem.font.size.body', light: '13px', dark: '13px' }] },
    },
    groups: [
      { key: 'components', label: 'Components', entries: ['button'], count: 1 },
      { key: 'glyphs', label: 'Glyphs', entries: ['check'], count: 1 },
      { key: 'patterns', label: 'Patterns', entries: [], count: 0 },
    ],
  })
  const tabs = canvasTabs(full)
  assert.deepEqual(
    tabs.map((tab) => tab.id),
    ['colour', 'type', 'components', 'glyphs'],
  )
  assert.equal(resolveTab(tabs, null), 'components')
  assert.equal(resolveTab(tabs, 'glyphs'), 'glyphs')
  // A tab that this system does not have falls back rather than showing an empty panel.
  assert.equal(resolveTab(tabs, 'patterns'), 'components')
  assert.equal(resolveTab(canvasTabs(view()), 'colour'), null)
})

test('pages hold eight, and a page that no longer exists is clamped', () => {
  assert.deepEqual(pageWindow(20, 1), { page: 1, pageCount: 3, from: 0, to: 8 })
  assert.deepEqual(pageWindow(20, 2), { page: 2, pageCount: 3, from: 8, to: 16 })
  assert.deepEqual(pageWindow(20, 9), { page: 3, pageCount: 3, from: 16, to: 20 })
  assert.deepEqual(pageWindow(0, 4), { page: 1, pageCount: 1, from: 0, to: 0 })
})

test('a colour belongs to the family that its path names', () => {
  assert.equal(rampFamily('ref.color.green.600'), 'green')
  assert.equal(rampFamily('ref.color.ink-950'), 'ink')
})

test('missing entries are those declared and not drawn, whether declared by stem or by path', () => {
  assert.deepEqual(missingEntries(['button', 'patterns/sign-in.html', 'gone'], ['button', 'sign-in']), ['gone'])
})

test('a new marker goes back through the manifest spelling of the entry', () => {
  const marked = new Set(['patterns:patterns/sign-in.html'])
  assert.equal(isNewEntry(marked, 'patterns', ['patterns/sign-in.html'], 'sign-in'), true)
  assert.equal(isNewEntry(marked, 'components', ['sign-in'], 'sign-in'), false)
  assert.equal(isNewEntry(undefined, 'patterns', ['patterns/sign-in.html'], 'sign-in'), false)
})

test('a system on screen keeps the stamp it had when the visit began; a listed one does not capture it', () => {
  const captured = new Map<string, string | null>()
  const stored: Record<string, string> = { '/a': '2026-01-01T00:00:00.000Z' }
  assert.equal(seenAtForVisit(captured, stored, '/a', false), '2026-01-01T00:00:00.000Z')
  assert.equal(captured.has('/a'), false)
  assert.equal(seenAtForVisit(captured, stored, '/a', true), '2026-01-01T00:00:00.000Z')
  stored['/a'] = '2026-06-01T00:00:00.000Z'
  // Recording the visit does not take the markers away while the person looks.
  assert.equal(seenAtForVisit(captured, stored, '/a', true), '2026-01-01T00:00:00.000Z')
  assert.equal(seenAtForVisit(captured, stored, '/never', true), null)
  assert.equal(captured.get('/never'), null)
})

// ── Previews ────────────────────────────────────────────────────────────────

test('the stage drawn is the one for the mode, else the first', () => {
  const stages = [
    { mode: 'light', html: '<b>light</b>' },
    { mode: 'dark', html: '<b>dark</b>' },
  ]
  assert.equal(representativeStage(stages, 'dark')?.html, '<b>dark</b>')
  assert.equal(representativeStage([{ mode: null, html: 'x' }], 'dark')?.html, 'x')
  assert.equal(representativeStage([], 'light'), null)
})

test('demo captions are removed from the markup, and the rest is kept', () => {
  const html = '<p class="demo-label big">Rows of buttons.</p><div class="demo-row"><button>Go</button></div>'
  assert.equal(stripDemoCaptions(html), '<div class="demo-row"><button>Go</button></div>')
})

test('a preview style sheet puts the base first, then the tokens, the page styles and the component, without imports', () => {
  const css = previewCss(':host{--a:1}', ['@import url(x.css);.page{}'], '.btn{}')
  assert.ok(css.startsWith(':host{all:initial;display:block}'))
  assert.ok(css.indexOf(':host{--a:1}') < css.indexOf('.page{}'))
  assert.ok(css.indexOf('.page{}') < css.indexOf('.btn{}'))
  assert.ok(!css.includes('@import'))
})

test('names that the door writes into markup are escaped', () => {
  const strip = glyphStripMarkup([{ name: 'a"><img src=x>', svg: '<svg></svg>' }])
  assert.ok(!strip.includes('"><img'))
  const card = cardMarkup(
    view({ identity: { ...view().identity, name: '<b>Brand</b>' }, specimen: { ...view().specimen, ramp: [{ path: 'p', light: 'red;}x', dark: 'blue' }] } }),
    'light',
  )
  assert.ok(card.includes('&lt;b&gt;Brand&lt;/b&gt;'))
  assert.ok(!card.includes('red;}'))
})
