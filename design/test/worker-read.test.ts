// The reader. Every way that a folder can fail is its own typed reason that
// carries the path, the view is ready to draw in a shadow root, nothing out of
// the bundle is ever read, and each entry is dated by git or its birth time.

import assert from 'node:assert/strict'
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { entryKey } from '../extension/src/contract'
import { readBundle } from '../extension/src/worker/bundle-read'
import {
  commitAt,
  EXAMPLE_DIR,
  editManifest,
  editTokens,
  exampleCopy,
  git,
  remove,
  scratch,
  snapshot,
} from './worker-fixtures'

async function readOk(dir: string) {
  const result = await readBundle(dir)
  assert.equal(result.ok, true, result.ok ? '' : result.message)
  if (!result.ok) throw new Error('unreachable')
  return result.view
}

test('the example reads whole: identity, accent per mode, groups in manifest order, components with stages', async () => {
  const dir = exampleCopy()
  try {
    const view = await readOk(dir)
    assert.equal(view.identity.path, dir)
    assert.equal(view.identity.name, 'example')
    assert.match(view.identity.accent.light ?? '', /^#/)
    assert.match(view.identity.accent.dark ?? '', /^#/)
    assert.notEqual(view.identity.accent.light, view.identity.accent.dark)

    const declared = Object.entries(view.manifest.contents)
      .filter(([, value]) => Array.isArray(value) && value.length > 0)
      .map(([key]) => key)
    assert.deepEqual(
      view.groups.map((group) => group.key),
      declared,
    )
    assert.ok(view.specimen.ramp.length > 0)
    assert.ok(view.specimen.tokens.space.length > 0)
    for (const token of view.specimen.tokens.space) assert.ok(!token.light.includes('{'), token.light)

    const button = view.components.find((component) => component.name === 'button')
    assert.ok(button)
    assert.ok(button.stages.length >= 2)
    assert.deepEqual(
      button.stages.map((stage) => stage.mode),
      ['light', 'dark'],
    )
    assert.equal(view.patterns[0]?.name, 'sign-in')
    assert.equal(view.glyphs[0]?.name, 'check')
  } finally {
    remove(dir)
  }
})

test('the view is ready for a shadow root: :host selectors, and nothing that runs', async () => {
  const dir = exampleCopy()
  try {
    const componentDir = join(dir, 'components', 'button')
    writeFileSync(join(componentDir, 'component.css'), ':root{--x:1px}body{margin:0}html body .btn{color:red}')
    writeFileSync(
      join(componentDir, 'component.html'),
      '<!doctype html><html><head><style>body.dark{color:blue}</style><link rel="stylesheet" href="../../foundations/tokens.css"></head>' +
        '<body><div data-mode="light"><button onclick="steal()">Go</button><a href="javascript:alert(1)">x</a>' +
        '<script>alert(1)</script></div><style>:root[data-mode="dark"]{color:white}</style></body></html>',
    )
    const view = await readOk(dir)
    assert.match(view.specimen.tokensCss, /^:host \{$/m)
    assert.match(view.specimen.tokensCss, /^:host\(\[data-mode="dark"\]\), \[data-mode="dark"\] \{$/m)
    assert.ok(!/:root/.test(view.specimen.tokensCss.replace(/\/\*[\s\S]*?\*\//g, '')))

    const button = view.components.find((component) => component.name === 'button')
    assert.ok(button)
    assert.equal(button.css, ':host{--x:1px}:host{margin:0}:host .btn{color:red}')
    assert.deepEqual(button.inlineStyles, [':host(.dark){color:blue}', ':host([data-mode="dark"]){color:white}'])
    assert.equal(button.stages.length, 1, 'a style block in the body is not a stage')
    const html = button.stages[0]?.html ?? ''
    assert.ok(!/<script/i.test(html))
    assert.ok(!/onclick/i.test(html))
    assert.ok(!/javascript:/i.test(html))
    assert.ok(!/<style/i.test(html))
  } finally {
    remove(dir)
  }
})

test('each way that a folder can fail is its own reason, carrying the path', async () => {
  const parent = scratch('fail')
  try {
    const gone = join(parent, 'not-there')
    const missing = await readBundle(gone)
    assert.deepEqual(missing.ok ? null : [missing.reason, missing.path], ['missing', gone])

    const empty = join(parent, 'empty')
    mkdirSync(empty)
    const noManifest = await readBundle(empty)
    assert.equal(noManifest.ok ? null : noManifest.reason, 'no-manifest')

    const broken = join(parent, 'broken')
    mkdirSync(broken)
    writeFileSync(join(broken, 'design-system.json'), '{ not json')
    const invalid = await readBundle(broken)
    assert.equal(invalid.ok ? null : invalid.reason, 'invalid-manifest')

    const file = join(parent, 'a-file')
    writeFileSync(file, 'x')
    const notFolder = await readBundle(file)
    assert.equal(notFolder.ok ? null : notFolder.reason, 'missing')
  } finally {
    remove(parent)
  }
})

test('a bundle with no token file still reads, with no accent', async () => {
  const dir = exampleCopy()
  try {
    rmSync(join(dir, 'foundations', 'tokens.tokens.json'))
    const view = await readOk(dir)
    assert.deepEqual(view.identity.accent, { light: null, dark: null })
    assert.equal(view.specimen.tokensCss, '')
  } finally {
    remove(dir)
  }
})

test('the accent comes from the token source, not the generated tokens.css', async () => {
  const dir = exampleCopy()
  try {
    editTokens(dir, (tokens) => {
      tokens.ref.color.green['600'].$value = '#123456'
    })
    assert.equal((await readOk(dir)).identity.accent.light, '#123456')
  } finally {
    remove(dir)
  }
})

test('a token value that could not be drawn safely is left out', async () => {
  const dir = exampleCopy()
  try {
    editTokens(dir, (tokens) => {
      tokens.sem.space.hostile = { $type: 'dimension', $value: 'url(http://evil/x.png)' }
      tokens.sem.space.injected = { $type: 'dimension', $value: '10px; background:red' }
      tokens.sem.space.fine = { $type: 'dimension', $value: '11px' }
    })
    const paths = (await readOk(dir)).specimen.tokens.space.map((token) => token.path)
    assert.ok(!paths.includes('sem.space.hostile'))
    assert.ok(!paths.includes('sem.space.injected'))
    assert.ok(paths.includes('sem.space.fine'))
  } finally {
    remove(dir)
  }
})

test('bare names and an unknown group read too, and an empty group is not drawn', async () => {
  const dir = exampleCopy()
  try {
    editManifest(dir, (manifest) => {
      manifest.contents.glyphs = ['check.svg']
      manifest.contents.patterns = []
      manifest.contents.motionRules = ['ease-standard']
    })
    const view = await readOk(dir)
    assert.equal(view.glyphs[0]?.name, 'check')
    const keys = view.groups.map((group) => group.key)
    assert.ok(keys.includes('motionRules'))
    assert.ok(!keys.includes('patterns'))
  } finally {
    remove(dir)
  }
})

test('an asset inside the bundle is inlined, and one outside it or remote is refused and reported', async () => {
  const dir = exampleCopy()
  const outside = scratch('outside')
  try {
    const componentDir = join(dir, 'components', 'button')
    writeFileSync(join(componentDir, 'mark.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
    writeFileSync(join(outside, 'private.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><title>private</title></svg>')
    symlinkSync(join(outside, 'private.svg'), join(componentDir, 'linked.svg'))
    writeFileSync(
      join(componentDir, 'component.css'),
      '.a{background:url("mark.svg")}.b{background:url("../../../../etc/passwd")}' +
        '.c{background:url("http://evil/x.png")}.d{background:url(linked.svg)}',
    )
    const button = (await readOk(dir)).components.find((component) => component.name === 'button')
    assert.ok(button)
    assert.equal(button.css.match(/data:image\/svg\+xml;base64,/g)?.length, 1, 'only the asset inside is inlined')
    assert.ok(!button.css.includes('http://evil'))
    assert.deepEqual(button.unresolvedRefs.sort(), ['../../../../etc/passwd', 'http://evil/x.png', 'linked.svg'])
  } finally {
    remove(dir, outside)
  }
})

test('a pattern draws with the stylesheets that it links inside the bundle, and not its page height', async () => {
  const dir = exampleCopy()
  const outside = scratch('outside')
  try {
    writeFileSync(join(outside, 'private.css'), '.secret{color:red}')
    writeFileSync(
      join(dir, 'patterns', 'sign-in.html'),
      '<!doctype html><html><head>' +
        '<link rel="stylesheet" href="../foundations/tokens.css" />' +
        '<link rel="stylesheet" href="../components/button/component.css" />' +
        `<link rel="stylesheet" href="${join(outside, 'private.css')}" />` +
        '<link rel="stylesheet" href="../../../outside.css" />' +
        '<style>body{min-height:100vh;display:grid;place-items:center}</style>' +
        '</head><body><button class="ds-button">Sign in</button></body></html>',
    )
    const pattern = (await readOk(dir)).patterns.find((each) => each.name === 'sign-in')
    assert.ok(pattern)
    const css = pattern.inlineStyles.join('\n')
    assert.ok(css.includes('.ds-button'), 'the button stylesheet is inlined')
    assert.ok(!css.includes('--ref-color'), 'the token file is not inlined, because the door draws the tokens itself')
    assert.ok(!css.includes('.secret'), 'a stylesheet outside the bundle is not read')
    assert.ok(!/min-height:\s*100vh/.test(css), 'the page height on the host is dropped')
    assert.ok(css.includes(':host{display:grid;place-items:center}'))
    assert.deepEqual(pattern.unresolvedRefs.sort(), [join(outside, 'private.css'), '../../../outside.css'].sort())
    assert.ok(!pattern.html.includes('<link'))
  } finally {
    remove(dir, outside)
  }
})

test('files and folders that are links out of the bundle are read as absent', async () => {
  const dir = exampleCopy()
  const outside = scratch('outside')
  try {
    const secret = join(outside, 'id_ed25519')
    writeFileSync(secret, '-----BEGIN OPENSSH PRIVATE KEY----- secret')
    for (const path of [
      join(dir, 'glyphs', 'check.svg'),
      join(dir, 'patterns', 'sign-in.html'),
      join(dir, 'components', 'button', 'component.md'),
      join(dir, 'foundations', 'tokens.tokens.json'),
    ]) {
      rmSync(path)
      symlinkSync(secret, path)
    }
    const view = await readOk(dir)
    assert.ok(!JSON.stringify(view).includes('PRIVATE KEY'))
    assert.deepEqual(view.glyphs, [])
    assert.deepEqual(view.patterns, [])

    rmSync(join(dir, 'design-system.json'))
    cpSync(join(EXAMPLE_DIR, 'design-system.json'), join(outside, 'design-system.json'))
    symlinkSync(join(outside, 'design-system.json'), join(dir, 'design-system.json'))
    const linked = await readBundle(dir)
    assert.equal(linked.ok ? null : linked.reason, 'no-manifest')
  } finally {
    remove(dir, outside)
  }
})

test('a glyph or pattern named by a path that climbs out of the bundle is not read', async () => {
  const dir = exampleCopy()
  try {
    editManifest(dir, (manifest) => {
      manifest.contents.glyphs = ['check', '../../outside/private']
      manifest.contents.patterns = ['../../outside/private']
    })
    const view = await readOk(dir)
    assert.deepEqual(
      view.glyphs.map((glyph) => glyph.name),
      ['check'],
    )
    assert.deepEqual(view.patterns, [])
  } finally {
    remove(dir)
  }
})

test('a read changes nothing on disk', async () => {
  const dir = exampleCopy()
  try {
    const before = snapshot(dir)
    await readOk(dir)
    assert.deepEqual(snapshot(dir), before)
  } finally {
    remove(dir)
  }
})

test('inside a repository each entry is dated by the commit that added it, and a restore keeps the first date', async () => {
  const repo = scratch('git')
  try {
    const bundleDir = join(repo, 'design-system')
    cpSync(EXAMPLE_DIR, bundleDir, { recursive: true })
    git(repo, 'init', '-q', '-b', 'main')
    commitAt(repo, '2026-01-05T10:00:00+00:00', 'the system arrives')
    cpSync(join(bundleDir, 'components', 'button'), join(bundleDir, 'components', 'late'), { recursive: true })
    editManifest(bundleDir, (manifest) => {
      manifest.contents.components.push('late')
    })
    commitAt(repo, '2026-06-02T09:30:00+00:00', 'one more component')
    rmSync(join(bundleDir, 'components', 'button'), { recursive: true })
    commitAt(repo, '2026-07-01T10:00:00+00:00', 'drop it')
    cpSync(join(bundleDir, 'components', 'late'), join(bundleDir, 'components', 'button'), { recursive: true })
    commitAt(repo, '2026-08-01T10:00:00+00:00', 'bring it back')
    cpSync(join(bundleDir, 'components', 'late'), join(bundleDir, 'components', 'never-committed'), { recursive: true })
    editManifest(bundleDir, (manifest) => {
      manifest.contents.components.push('never-committed')
    })

    const { addedAt } = await readOk(bundleDir)
    assert.equal(addedAt[entryKey('components', 'button')], '2026-01-05T10:00:00.000Z')
    assert.equal(addedAt[entryKey('components', 'late')], '2026-06-02T09:30:00.000Z')
    assert.equal(addedAt[entryKey('foundations', 'foundations/tokens.tokens.json')], '2026-01-05T10:00:00.000Z')
    const uncommitted = addedAt[entryKey('components', 'never-committed')]
    if (uncommitted !== undefined) assert.ok(Date.now() - Date.parse(uncommitted) < 60 * 60 * 1000, uncommitted)
  } finally {
    remove(repo)
  }
})

test('outside a repository the dates are birth times, and the read never fails for it', async () => {
  const dir = exampleCopy()
  try {
    const { addedAt } = await readOk(dir)
    for (const [key, iso] of Object.entries(addedAt)) {
      assert.ok(Date.now() - Date.parse(iso) < 60 * 60 * 1000, `${key}: ${iso}`)
    }
  } finally {
    remove(dir)
  }
})
