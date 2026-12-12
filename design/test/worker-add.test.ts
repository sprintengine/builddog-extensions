// Adding, replacing and removing a project's design system on disk. Nothing is
// written over without `replace`, a source with a link that leads out of it is
// refused before anything is copied, a replace swaps safely, and removing never
// touches a folder that is not a design system.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { addSystem, removeSystem } from '../extension/src/worker/add'
import { parseManifest } from '../extension/src/worker/manifest'
import { EXAMPLE_DIR, exampleCopy, remove, scratch, snapshot, TEMPLATES_DIR } from './worker-fixtures'

const NOW = new Date('2026-12-01T09:00:00.000Z')
const now = () => NOW

function manifestAt(dir: string) {
  return parseManifest(readFileSync(join(dir, 'design-system.json'), 'utf8'))
}

/** Nothing but the project's own files: no staging folder or old copy is left behind. */
function hiddenLeftovers(root: string): string[] {
  return readdirSync(root).filter((name) => name.startsWith('.design-system-'))
}

test('a copy lands whole at design-system/ with provenance stamped, and the source is unchanged', async () => {
  const root = scratch('project')
  const source = exampleCopy()
  try {
    const before = snapshot(source)
    const added = await addSystem({ root, source: { kind: 'copy', dir: source }, replace: false, now })
    assert.deepEqual(added, { ok: true, path: join(root, 'design-system'), name: 'example', version: '0.1.0' })
    const copied = manifestAt(join(root, 'design-system'))
    assert.equal(copied.provenance.attachedAt, NOW.toISOString())
    assert.equal(copied.provenance.sourceLibraryId, 'example')
    assert.equal(copied.provenance.sourceLibraryVersion, '0.1.0')
    assert.ok(existsSync(join(root, 'design-system', 'components', 'button', 'component.html')))
    assert.ok(existsSync(join(root, 'design-system', 'scripts', 'build-tokens.mjs')))
    assert.deepEqual(snapshot(source), before)
    assert.deepEqual(hiddenLeftovers(root), [])
  } finally {
    remove(root, source)
  }
})

test('an empty system has the layout, the templates as they are, and a fresh manifest', async () => {
  const root = scratch('project')
  try {
    const added = await addSystem({
      root,
      source: { kind: 'empty', templatesDir: TEMPLATES_DIR, name: 'Acme Web', summary: '  For   the web app. ' },
      replace: false,
      now,
    })
    assert.equal(added.ok, true)
    const dir = join(root, 'design-system')
    const manifest = manifestAt(dir)
    assert.equal(manifest.name, 'acme-web')
    assert.equal(manifest.summary, 'For the web app.')
    assert.deepEqual(manifest.contents.components, [])
    for (const folder of ['foundations', 'components', 'patterns', 'glyphs', 'assets', 'catalog', 'scripts']) {
      assert.ok(existsSync(join(dir, folder)), folder)
    }
    assert.equal(readFileSync(join(dir, 'USAGE.md'), 'utf8'), readFileSync(join(TEMPLATES_DIR, 'USAGE.md'), 'utf8'))
  } finally {
    remove(root)
  }
})

test('an existing design-system/ is a conflict without replace, and nothing is written', async () => {
  const root = scratch('project')
  try {
    mkdirSync(join(root, 'design-system'))
    writeFileSync(join(root, 'design-system', 'notes.md'), 'mine')
    const before = snapshot(root)
    const added = await addSystem({ root, source: { kind: 'copy', dir: EXAMPLE_DIR }, replace: false, now })
    assert.equal(added.ok ? null : added.stage, 'conflict')
    // Replace refuses too, because that folder is not a design system.
    const replaced = await addSystem({ root, source: { kind: 'copy', dir: EXAMPLE_DIR }, replace: true, now })
    assert.equal(replaced.ok ? null : replaced.stage, 'conflict')
    assert.deepEqual(snapshot(root), before)
    assert.deepEqual(hiddenLeftovers(root), [])
  } finally {
    remove(root)
  }
})

test('replace swaps the old system for the new one and leaves nothing beside it', async () => {
  const root = scratch('project')
  try {
    await addSystem({ root, source: { kind: 'copy', dir: EXAMPLE_DIR }, replace: false, now })
    writeFileSync(join(root, 'design-system', 'old-only.md'), 'old')
    const replaced = await addSystem({
      root,
      source: { kind: 'empty', templatesDir: TEMPLATES_DIR, name: 'fresh', summary: 'New start.' },
      replace: true,
      now,
    })
    assert.equal(replaced.ok, true)
    assert.equal(manifestAt(join(root, 'design-system')).name, 'fresh')
    assert.ok(!existsSync(join(root, 'design-system', 'old-only.md')))
    assert.deepEqual(hiddenLeftovers(root), [])
  } finally {
    remove(root)
  }
})

test('a source with a link that leads out of it is refused before anything is copied', async () => {
  const root = scratch('project')
  const source = exampleCopy()
  const outside = scratch('outside')
  try {
    writeFileSync(join(outside, 'secret'), 'secret')
    symlinkSync(join(outside, 'secret'), join(source, 'foundations', 'leak.css'))
    const added = await addSystem({ root, source: { kind: 'copy', dir: source }, replace: false, now })
    assert.equal(added.ok ? null : added.stage, 'source')
    assert.ok(!existsSync(join(root, 'design-system')))
    assert.deepEqual(hiddenLeftovers(root), [])
  } finally {
    remove(root, source, outside)
  }
})

test('a relative link that stays inside the source is copied as the same relative link', async () => {
  const root = scratch('project')
  const source = exampleCopy()
  try {
    symlinkSync('principles.md', join(source, 'foundations', 'readme.md'))
    const added = await addSystem({ root, source: { kind: 'copy', dir: source }, replace: false, now })
    assert.equal(added.ok, true)
    assert.equal(readlinkSync(join(root, 'design-system', 'foundations', 'readme.md')), 'principles.md')
  } finally {
    remove(root, source)
  }
})

test('a project that is itself a system, or that sits inside the source, is refused', async () => {
  const system = exampleCopy()
  try {
    const self = await addSystem({ root: system, source: { kind: 'copy', dir: EXAMPLE_DIR }, replace: false, now })
    assert.equal(self.ok ? null : self.stage, 'target')
    const inner = join(system, 'inner')
    mkdirSync(inner)
    const nested = await addSystem({ root: inner, source: { kind: 'copy', dir: system }, replace: false, now })
    assert.equal(nested.ok ? null : nested.stage, 'source')
  } finally {
    remove(system)
  }
})

test('remove takes a system away, is idempotent, removes a link as a link, and leaves other folders alone', async () => {
  const root = scratch('project')
  const elsewhere = exampleCopy()
  try {
    await addSystem({ root, source: { kind: 'copy', dir: EXAMPLE_DIR }, replace: false, now })
    assert.deepEqual(await removeSystem(root), { ok: true, removed: true })
    assert.deepEqual(await removeSystem(root), { ok: true, removed: false })

    symlinkSync(elsewhere, join(root, 'design-system'))
    assert.deepEqual(await removeSystem(root), { ok: true, removed: true })
    assert.ok(existsSync(join(elsewhere, 'design-system.json')), 'the folder that the link led to is kept')

    mkdirSync(join(root, 'design-system'))
    writeFileSync(join(root, 'design-system', 'tokens.css'), 'not a system')
    const refused = await removeSystem(root)
    assert.equal(refused.ok, false)
    assert.ok(existsSync(join(root, 'design-system', 'tokens.css')))
  } finally {
    remove(root, elsewhere)
  }
})
