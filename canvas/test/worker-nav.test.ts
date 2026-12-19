// The door's list in the sidebar, as the worker sets it on the SDK's fake host:
// when it starts, before each call that changed a board answers, whether the
// door or an agent made it, and on the timer only when the list's words moved.

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import type { ExtensionDoorNav } from '@builddog/extension-sdk'
import { createFakeMainHost } from '@builddog/extension-sdk/testing'

import type { BoardScene } from '../extension/src/shared/contract'
import type { Transferred } from '../extension/src/shared/transfer'
import type { CanvasBoardSummary, CanvasElement } from '../extension/src/shared/types'
import { activate } from '../extension/src/main'
import type { GeometryClient } from '../extension/src/worker/geometry'
import { NAV_REFRESH_MS } from '../extension/src/worker/nav'
import { manifest } from './manifest'
import { workerFixture } from './worker-fixtures'

const DOOR = 'd-test'

function rows(nav: ExtensionDoorNav | undefined): Array<[string, string | undefined]> {
  return (nav?.items ?? []).map((item) => [item.label, item.detail])
}

/** Let the work that a timer set going run to its end. The store keeps its index in memory, so none of it waits on the disk. */
function drained(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

test('the worker sets the list when it starts, with the boards that are already there', async () => {
  const fixture = await workerFixture()
  try {
    assert.equal(fixture.navs.length, 1, 'set once at the start')
    assert.deepEqual(fixture.navs[0]?.items, [])
    assert.equal(fixture.navs[0]?.create?.label, 'New board')

    await fixture.operate('boards.create', { name: 'Kept' })
    const again = createFakeMainHost({ manifest, dataDir: fixture.main.host.getModuleDataDir() })
    // A worker that is started again, with a page that is not needed here.
    const geometry = { call: async () => ({ ok: false }), report: () => null, warm: async () => {} }
    activate(again.host, { geometry: geometry as unknown as GeometryClient })
    await again.startup()
    assert.deepEqual(
      again.doorNavs.get('canvas')?.items.map((item) => item.label),
      ['Kept'],
    )
  } finally {
    fixture.dispose()
  }
})

test('the list follows the boards that the door makes, renames and deletes, before each call answers', async () => {
  let clock = 1_000_000
  const fixture = await workerFixture({ now: () => clock })
  try {
    const first = await fixture.operate<{ board: CanvasBoardSummary }>('boards.create', {})
    assert.equal(fixture.navs.length, 2)
    clock += 1_000
    await fixture.operate('boards.create', {})
    assert.deepEqual(rows(fixture.navs.at(-1)), [
      ['Untitled 2', 'now'],
      ['Untitled', 'now'],
    ])
    const row = fixture.navs.at(-1)?.items[1]
    assert.equal(row?.id, first.board.id)
    assert.deepEqual(
      row?.menu?.map((item) => item.label),
      ['Rename', 'Delete'],
    )
    assert.equal(fixture.navs.at(-1)?.selected, undefined, 'each client keeps its own selection')

    await fixture.operate('boards.rename', { id: first.board.id, name: 'Flows' })
    assert.deepEqual(
      fixture.navs.at(-1)?.items.map((item) => item.label),
      ['Untitled 2', 'Flows'],
    )

    await fixture.operate('boards.delete', { id: first.board.id })
    assert.deepEqual(
      fixture.navs.at(-1)?.items.map((item) => item.label),
      ['Untitled 2'],
    )

    const sent = fixture.navs.length
    await fixture.read('boards.list', {})
    const refused = await fixture.answer('operate', 'boards.rename', { id: first.board.id, name: 'Gone' })
    assert.equal(refused.ok, false)
    assert.equal(fixture.navs.length, sent, 'what changes no board sends nothing')
  } finally {
    fixture.dispose()
  }
})

test('the list follows the boards that an agent makes and draws on, and the board that the person draws on', async () => {
  let clock = 1_000_000
  const fixture = await workerFixture({ now: () => clock })
  try {
    const box = (text: string) => [{ tempId: 'box', type: 'rectangle', x: 0, y: 0, width: 200, height: 80, text }]
    const drawn = await fixture.tool('canvas_edit', { board: 'Architecture', create: box('Auth') })
    assert.equal(drawn.isError, false, JSON.stringify(drawn.structured))
    clock += 1_000
    const imported = await fixture.tool('canvas_import', { board: 'Flow', mermaid: 'flowchart TD\n  A --> B' })
    assert.equal(imported.isError, false, JSON.stringify(imported.structured))
    assert.deepEqual(
      fixture.navs.at(-1)?.items.map((item) => item.label),
      ['Flow', 'Architecture'],
    )

    // An agent draws on the older board, which moves to the top.
    clock += 1_000
    await fixture.tool('canvas_edit', { board: 'Architecture', create: box('Billing') })
    assert.deepEqual(
      fixture.navs.at(-1)?.items.map((item) => item.label),
      ['Architecture', 'Flow'],
    )

    const sent = fixture.navs.length
    await fixture.tool('canvas_describe', { board: 'Flow' })
    assert.equal(fixture.navs.length, sent, 'reading a board sends nothing')

    // The person draws on the other board, which moves to the top.
    clock += 1_000
    const flow = fixture.navs.at(-1)?.items[1]?.id as string
    const opened = await fixture.read<Transferred<BoardScene>>('board.open', { id: flow, door: DOOR })
    assert.ok('inline' in opened)
    const mine = {
      id: 'mine',
      type: 'ellipse',
      x: 0,
      y: 300,
      width: 80,
      height: 80,
      version: 1,
      versionNonce: 5,
      isDeleted: false,
    } as unknown as CanvasElement
    await fixture.operate('board.commit', {
      id: flow,
      door: DOOR,
      baseRevision: opened.inline.revision,
      elements: [mine],
      appState: {},
      files: {},
    })
    assert.deepEqual(
      fixture.navs.at(-1)?.items.map((item) => item.label),
      ['Flow', 'Architecture'],
    )
  } finally {
    fixture.dispose()
  }
})

test('the timer sends the list again only when the times beside the rows changed', async () => {
  mock.timers.enable({ apis: ['setInterval'] })
  let clock = 1_000_000
  const fixture = await workerFixture({ now: () => clock })
  try {
    await fixture.operate('boards.create', { name: 'Ideas' })
    const sent = fixture.navs.length
    assert.deepEqual(rows(fixture.navs.at(-1)), [['Ideas', 'now']])

    clock += 30_000
    mock.timers.tick(NAV_REFRESH_MS)
    await drained()
    assert.equal(fixture.navs.length, sent, 'still "now", so nothing is sent')

    clock += 31_000
    mock.timers.tick(NAV_REFRESH_MS)
    await drained()
    assert.equal(fixture.navs.length, sent + 1)
    assert.deepEqual(rows(fixture.navs.at(-1)), [['Ideas', '1m']])

    clock += 10_000
    mock.timers.tick(NAV_REFRESH_MS)
    await drained()
    assert.equal(fixture.navs.length, sent + 1, 'still "1m", so nothing is sent')
  } finally {
    fixture.dispose()
    mock.timers.reset()
  }
})
