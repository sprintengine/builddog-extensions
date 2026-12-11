// The worker's methods on the SDK's fake host, called as the door calls them.
// The listing folds open and closed workspaces into one row for each
// repository, and every method that names a folder accepts only what the
// listing holds.

import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { createFakeMainHost } from '@builddog/extension-sdk/testing'

import type { AddResult, BundleReadResult, ListResult, RemoveResult } from '../extension/src/contract'
import { activate } from '../extension/src/main'
import { commitAt, EXAMPLE_DIR, EXTENSION_ROOT, git, remove, scratch } from './worker-fixtures'
import { manifest } from './manifest'

const NOW = new Date('2026-12-01T09:00:00.000Z')

function worker(workspaces: Array<{ id: string; name: string; folderPath: string | null }>) {
  const main = createFakeMainHost({
    manifest,
    moduleRoot: EXTENSION_ROOT,
    workspaces: workspaces.map((workspace) => ({ ...workspace, mode: 'standard' })),
  })
  activate(main.host, { now: () => NOW })
  const call = async <T>(kind: 'read' | 'operate', method: string, params: unknown): Promise<T> => {
    const answer = await (kind === 'read'
      ? main.methods.read(method as never, params as never)
      : main.methods.operate(method as never, params as never))
    assert.equal(answer.ok, true, answer.ok ? '' : `${answer.code}: ${answer.message}`)
    return (answer as { result: T }).result
  }
  return { main, call }
}

test('the listing folds a repository and its worktrees into one row, open and closed, and marks the systems', async () => {
  const base = scratch('projects')
  try {
    const app = join(base, 'app')
    mkdirSync(app)
    git(app, 'init', '-q', '-b', 'main')
    writeFileSync(join(app, 'README.md'), 'App\n')
    commitAt(app, '2026-01-05T10:00:00+00:00', 'start')
    const worktree = join(base, 'app-feature')
    git(app, 'worktree', 'add', '-q', '-b', 'feature', worktree)
    const plain = join(base, 'plain')
    mkdirSync(plain)
    const kit = join(base, 'kit')
    mkdirSync(kit)

    const { main, call } = worker([
      { id: 'ws-feature', name: 'app-feature', folderPath: worktree },
      { id: 'ws-plain', name: 'Plain', folderPath: plain },
      { id: 'ws-app', name: 'App', folderPath: app },
      { id: 'ws-kit', name: 'Kit', folderPath: kit },
      { id: 'ws-gone', name: 'Gone', folderPath: join(base, 'gone') },
      { id: 'ws-none', name: 'No folder', folderPath: null },
    ])
    main.services.workspaces.close('ws-app')

    // A system is added to the app's main checkout, and the kit is a system kept at its own root.
    const added = await call<AddResult>('operate', 'systems.add', { root: app, from: { kind: 'example' } })
    assert.equal(added.ok, true)
    const copied = await call<AddResult>('operate', 'systems.add', { root: kit, from: { kind: 'system', path: join(app, 'design-system') } })
    assert.equal(copied.ok, true)
    await call<RemoveResult>('operate', 'systems.remove', { root: kit })
    const { projects: before } = await call<ListResult>('read', 'systems.list', {})
    assert.equal(before.find((row) => row.root === kit)?.system, null)
    await call('operate', 'systems.add', { root: kit, from: { kind: 'example' } })

    const { projects } = await call<ListResult>('read', 'systems.list', {})
    assert.deepEqual(
      projects.map((row) => [row.root, row.name]),
      [
        [app, 'App'],
        [plain, 'Plain'],
        [kit, 'Kit'],
      ],
    )
    const appRow = projects[0]
    assert.equal(appRow?.system?.path, join(app, 'design-system'))
    assert.equal(appRow?.system?.attached, true)
    assert.equal(appRow?.system?.identity?.name, 'example')
    assert.match(appRow?.system?.identity?.accent.light ?? '', /^#/)
    assert.equal(projects[1]?.system, null)
    assert.deepEqual(main.undeclared, [])
  } finally {
    remove(base)
  }
})

test('a project kept as a system at its root is listed as not attached, and is never given another or removed', async () => {
  const base = scratch('projects')
  try {
    const kit = join(base, 'kit')
    cpSync(EXAMPLE_DIR, kit, { recursive: true })
    const { call } = worker([{ id: 'ws-kit', name: 'Kit', folderPath: kit }])

    const { projects } = await call<ListResult>('read', 'systems.list', {})
    assert.deepEqual(projects[0]?.system && { path: projects[0].system.path, attached: projects[0].system.attached }, {
      path: kit,
      attached: false,
    })
    const added = await call<AddResult>('operate', 'systems.add', { root: kit, from: { kind: 'example' } })
    assert.equal(added.ok ? null : added.stage, 'target')
    assert.deepEqual(await call<RemoveResult>('operate', 'systems.remove', { root: kit }), { ok: true, removed: false })
    assert.ok(existsSync(join(kit, 'design-system.json')))
    const read = await call<BundleReadResult>('read', 'systems.read', { path: kit })
    assert.equal(read.ok, true)
  } finally {
    remove(base)
  }
})

test('read, add and remove accept only what the listing holds', async () => {
  const base = scratch('projects')
  const stranger = scratch('stranger')
  try {
    const app = join(base, 'app')
    mkdirSync(app)
    const { main, call } = worker([{ id: 'ws-app', name: 'App', folderPath: app }])

    const exampleRead = await call<BundleReadResult>('read', 'systems.read', { path: EXAMPLE_DIR })
    assert.equal(exampleRead.ok, true, 'the example may always be read')
    const refusedRead = await main.methods.read('systems.read' as never, { path: `${EXAMPLE_DIR}/../..` } as never)
    assert.equal(refusedRead.ok ? null : refusedRead.code, 'not_listed')
    const strangerRead = await main.methods.read('systems.read' as never, { path: stranger } as never)
    assert.equal(strangerRead.ok ? null : strangerRead.code, 'not_listed')

    const badRoot = await call<AddResult>('operate', 'systems.add', { root: stranger, from: { kind: 'example' } })
    assert.equal(badRoot.ok ? null : badRoot.stage, 'request')
    const badSource = await call<AddResult>('operate', 'systems.add', { root: app, from: { kind: 'system', path: stranger } })
    assert.equal(badSource.ok ? null : badSource.stage, 'source')
    const badRemove = await call<RemoveResult>('operate', 'systems.remove', { root: stranger })
    assert.equal(badRemove.ok, false)
    assert.ok(!existsSync(join(app, 'design-system')))

    const invalid = await main.methods.operate('systems.add' as never, { root: 'relative/path', from: { kind: 'example' } } as never)
    assert.equal(invalid.ok ? null : invalid.code, 'invalid_params')
  } finally {
    remove(base, stranger)
  }
})

test('add, replace and remove through the methods, and the example reads', async () => {
  const base = scratch('projects')
  try {
    const app = join(base, 'app')
    mkdirSync(app)
    const { call } = worker([{ id: 'ws-app', name: 'My App', folderPath: app }])

    const example = await call<BundleReadResult>('read', 'systems.example', {})
    assert.equal(example.ok && example.view.identity.name, 'example')

    const empty = await call<AddResult>('operate', 'systems.add', { root: app, from: { kind: 'empty' } })
    assert.deepEqual(empty, { ok: true, path: join(app, 'design-system'), name: 'my-app', version: '0.1.0' })
    const conflict = await call<AddResult>('operate', 'systems.add', { root: app, from: { kind: 'example' } })
    assert.equal(conflict.ok ? null : conflict.stage, 'conflict')
    const replaced = await call<AddResult>('operate', 'systems.add', { root: app, from: { kind: 'example' }, replace: true })
    assert.equal(replaced.ok && replaced.name, 'example')

    const read = await call<BundleReadResult>('read', 'systems.read', { path: join(app, 'design-system') })
    assert.equal(read.ok && read.view.components.length, 1)

    assert.deepEqual(await call<RemoveResult>('operate', 'systems.remove', { root: app }), { ok: true, removed: true })
    assert.ok(!existsSync(join(app, 'design-system')))
  } finally {
    remove(base)
  }
})

test('the last-looked stamps are kept in the extension storage', async () => {
  const { main, call } = worker([])
  assert.deepEqual(await call('read', 'systems.seen', {}), { seen: {} })
  assert.deepEqual(await call('operate', 'systems.markSeen', { path: '/Users/dev/projects/app/design-system' }), {
    seenAt: NOW.toISOString(),
  })
  assert.deepEqual(await call('read', 'systems.seen', {}), {
    seen: { '/Users/dev/projects/app/design-system': NOW.toISOString() },
  })
  assert.deepEqual(main.undeclared, [])
})
