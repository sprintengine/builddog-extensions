// The worker on the SDK's fake host: the agents' tools, the door's methods with
// their pieces, the merge on a commit and its reply, and what happens when the
// person and an agent touch the same shape.

import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { test } from 'node:test'

import type { BoardChanges, BoardCommitReply, BoardScene } from '../extension/src/shared/contract'
import { fromPieces, type Transferred, toPieces } from '../extension/src/shared/transfer'
import type { CanvasBoardSummary, CanvasElement } from '../extension/src/shared/types'
import { CANVAS_TOOL_DECLARATIONS } from '../extension/src/worker/tools'
import { readFileSync } from 'node:fs'
import { type WorkerFixture, workerFixture } from './worker-fixtures'

const DOOR = 'd-test'

async function receive<T>(fixture: WorkerFixture, value: Transferred<T>): Promise<T> {
  if ('inline' in value) return value.inline
  const pieces: string[] = []
  for (let index = 0; index < value.pieces; index++) {
    const piece = await fixture.read<{ data: string }>('transfer.get', { transfer: value.transfer, index })
    pieces.push(piece.data)
  }
  return fromPieces(pieces) as T
}

async function openScene(fixture: WorkerFixture, id: string): Promise<BoardScene> {
  return receive(fixture, await fixture.read<Transferred<BoardScene>>('board.open', { id, door: DOOR }))
}

async function drawBox(fixture: WorkerFixture, board: string, text: string, x = 0) {
  const drawn = await fixture.tool('canvas_edit', {
    board,
    create: [{ tempId: 'box', type: 'rectangle', x, y: 0, width: 200, height: 80, text }],
  })
  assert.equal(drawn.isError, false, JSON.stringify(drawn.structured))
  return drawn.structured as { board: { id: string }; tempIds: Record<string, string> }
}

test('extension.json declares exactly the tools that the worker serves, and its files are there', () => {
  const root = new URL('../extension/', import.meta.url)
  const raw = JSON.parse(readFileSync(new URL('extension.json', root), 'utf8'))
  assert.deepEqual(raw.contributes.mcpTools, JSON.parse(JSON.stringify(CANVAS_TOOL_DECLARATIONS)))
  const [door] = raw.contributes.doors
  assert.equal(door.sidebar, true)
  const glyph = new URL(door.railIcon, root)
  assert.ok(existsSync(glyph), 'the rail glyph exists')
  assert.ok(statSync(glyph).size <= 32 * 1024, 'the rail glyph is at most 32 KiB')
  for (const page of raw.contributes.hiddenPages) assert.ok(existsSync(new URL(page.entry, root)))
})

test('the worker wakes its hidden page when it starts', async () => {
  const fixture = await workerFixture()
  try {
    assert.deepEqual(fixture.pageCalls, ['ping'])
  } finally {
    fixture.dispose()
  }
})

test('an agent draws on a board by name, and reads it back by name or id', async () => {
  const fixture = await workerFixture()
  try {
    const drawn = await drawBox(fixture, 'Architecture', 'Auth service')
    const listed = await fixture.tool('canvas_list')
    const boards = listed.structured.boards as Array<{ id: string; name: string; elementCount: number }>
    assert.equal(boards.length, 1)
    assert.equal(boards[0]?.name, 'Architecture')
    assert.equal(boards[0]?.id, drawn.board.id)
    assert.equal(boards[0]?.elementCount, 2, 'the box and its label')

    const described = await fixture.tool('canvas_describe', { board: 'architecture' })
    assert.equal(described.isError, false)
    assert.match(JSON.stringify(described.structured), /Auth service/)
    const byId = await fixture.tool('canvas_find', { board: drawn.board.id, query: 'auth' })
    assert.equal(byId.isError, false)
    assert.match(JSON.stringify(byId.structured), /Auth service/)

    const missing = await fixture.tool('canvas_describe', { board: 'Nowhere' })
    assert.equal(missing.isError, true)
    assert.equal((missing.structured.error as { code: string }).code, 'not_found')
  } finally {
    fixture.dispose()
  }
})

test('the door makes, renames and deletes boards, newest first, and hears that the list changed', async () => {
  let clock = 1_000_000
  const fixture = await workerFixture({ now: () => clock })
  try {
    const first = await fixture.operate<{ board: CanvasBoardSummary }>('boards.create', {})
    clock += 1_000
    const second = await fixture.operate<{ board: CanvasBoardSummary }>('boards.create', {})
    assert.equal(first.board.name, 'Untitled')
    assert.equal(second.board.name, 'Untitled 2')
    let listed = await fixture.read<{ boards: CanvasBoardSummary[] }>('boards.list', {})
    assert.deepEqual(
      listed.boards.map((board) => board.id),
      [second.board.id, first.board.id],
    )

    await fixture.operate('boards.rename', { id: first.board.id, name: 'Flows' })
    const clash = await fixture.answer('operate', 'boards.rename', { id: second.board.id, name: 'flows' })
    assert.equal(clash.ok, false, 'two boards may not share a name')

    await fixture.operate('boards.delete', { id: second.board.id })
    listed = await fixture.read<{ boards: CanvasBoardSummary[] }>('boards.list', {})
    assert.deepEqual(
      listed.boards.map((board) => board.name),
      ['Flows'],
    )
    const gone = await fixture.answer('read', 'board.open', { id: second.board.id, door: DOOR })
    assert.equal(gone.ok, false)
    assert.equal(gone.code, 'not_found')
    assert.ok(fixture.main.emitted.some((event) => event.topic === 'boards.changed'))
  } finally {
    fixture.dispose()
  }
})

test('a large board goes to the door in pieces, and a large commit comes back in pieces', async () => {
  const fixture = await workerFixture()
  try {
    const { board } = await fixture.operate<{ board: CanvasBoardSummary }>('boards.create', { name: 'Photos' })
    // A pasted image is a data URL in the board's files, easily far larger than one message.
    const image = `data:image/png;base64,${Buffer.alloc(150_000, 3).toString('base64')}`
    const element = {
      id: 'img1',
      type: 'image',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      version: 1,
      versionNonce: 11,
      isDeleted: false,
      fileId: 'file1',
    } as unknown as CanvasElement
    const commit = {
      id: board.id,
      door: DOOR,
      baseRevision: 0,
      elements: [element],
      appState: { viewBackgroundColor: '#ffffff' },
      files: { file1: { id: 'file1', mimeType: 'image/png', dataURL: image, created: 1 } },
    }
    const pieces = toPieces(commit)
    assert.ok(pieces.length > 1)
    const transfer = 'door-commit-1'
    for (const [index, data] of pieces.entries()) {
      await fixture.operate('transfer.put', { transfer, index, pieces: pieces.length, data })
    }
    const reply = await receive(
      fixture,
      await fixture.operate<Transferred<BoardCommitReply>>('board.commit', { transfer, pieces: pieces.length }),
    )
    assert.equal(reply.elements, null, 'the board is exactly what the door sent')
    assert.ok(reply.revision > 0)
    const changed = fixture.main.emitted.filter((event) => event.topic === 'board.changed').at(-1)
    assert.deepEqual(changed?.payload, { id: board.id, revision: reply.revision, door: DOOR })

    const opened = await fixture.read<Transferred<BoardScene>>('board.open', { id: board.id, door: DOOR })
    assert.ok('transfer' in opened, 'the scene is too large for one message')
    const scene: BoardScene = await receive(fixture, opened)
    assert.equal(scene.elements.length, 1)
    assert.equal((scene.files.file1 as { dataURL: string }).dataURL, image)

    const stale = await fixture.answer('operate', 'board.commit', { transfer: 'never-sent', pieces: 2 })
    assert.equal(stale.ok, false)
  } finally {
    fixture.dispose()
  }
})

test('a commit merges with what an agent drew meanwhile, and the reply carries what the door lacks', async () => {
  const fixture = await workerFixture()
  try {
    const drawn = await drawBox(fixture, 'Shared', 'First')
    const id = drawn.board.id
    const scene = await openScene(fixture, id)

    // The agent draws while the person is drawing too.
    await drawBox(fixture, id, 'Second', 400)
    const signal = fixture.main.emitted.filter((event) => event.topic === 'board.changed').at(-1)
    assert.ok(signal)
    assert.equal((signal.payload as { door?: string }).door, undefined, 'an agent edit is every door’s to fetch')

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
    const reply = await receive(
      fixture,
      await fixture.operate<Transferred<BoardCommitReply>>('board.commit', {
        id,
        door: DOOR,
        baseRevision: scene.revision,
        elements: [mine],
        appState: {},
        files: {},
      }),
    )
    const lacking = (reply.elements ?? []).map((element) => element.id)
    assert.ok(lacking.length > 0, 'the agent’s box comes back')
    assert.ok(!lacking.includes('mine'), 'the door’s own element does not')

    const changes = await receive(
      fixture,
      await fixture.read<Transferred<BoardChanges>>('board.changes', {
        id,
        since: reply.revision,
        knownFiles: [],
      }),
    )
    assert.deepEqual(changes.elements, [], 'nothing changed after the reply')

    const since = await receive(
      fixture,
      await fixture.read<Transferred<BoardChanges>>('board.changes', {
        id,
        since: scene.revision,
        knownFiles: [],
      }),
    )
    const ids = since.elements.map((element) => element.id).sort()
    assert.deepEqual(ids, [...lacking, 'mine'].sort(), 'only what changed after the door opened the board')
  } finally {
    fixture.dispose()
  }
})

test('an agent edit that the person keeps touching is answered interrupted, and writes nothing', async () => {
  const fixture = await workerFixture()
  try {
    const drawn = await drawBox(fixture, 'Contested', 'Box')
    const id = drawn.board.id
    const box = drawn.tempIds.box as string
    const scene = await openScene(fixture, id)
    let revision = scene.revision
    let version = 50
    fixture.beforeRequest.current = async (request) => {
      if (request.kind !== 'apply-edit') return
      const current = (await openScene(fixture, id)).elements.find((element) => element.id === box)
      version += 1
      const moved = { ...current, x: version * 10, version, versionNonce: version }
      const reply = await receive(
        fixture,
        await fixture.operate<Transferred<BoardCommitReply>>('board.commit', {
          id,
          door: DOOR,
          baseRevision: revision,
          elements: [moved],
          appState: {},
          files: {},
        }),
      )
      revision = reply.revision
    }
    const edited = await fixture.tool('canvas_edit', { board: id, update: [{ id: box, set: { x: 1_000 } }] })
    assert.equal(edited.isError, true)
    assert.equal((edited.structured.error as { code: string }).code, 'interrupted')
    fixture.beforeRequest.current = null
    const after = (await openScene(fixture, id)).elements.find((element) => element.id === box)
    assert.equal(after?.x, version * 10, 'the person’s last move stands')
  } finally {
    fixture.dispose()
  }
})

test('an edit sends the hidden page no files, and keeps the board\u2019s images', async () => {
  const fixture = await workerFixture()
  try {
    const { board } = await fixture.operate<{ board: CanvasBoardSummary }>('boards.create', { name: 'Images' })
    const dataURL = `data:image/png;base64,${Buffer.alloc(60_000, 5).toString('base64')}`
    const pieces = toPieces({
      id: board.id,
      door: DOOR,
      baseRevision: 0,
      elements: [{ id: 'img', type: 'image', x: 0, y: 0, width: 50, height: 50, version: 1, versionNonce: 1, isDeleted: false, fileId: 'f1' }],
      appState: {},
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL, created: 1 } },
    })
    for (const [index, data] of pieces.entries()) {
      await fixture.operate('transfer.put', { transfer: 'images-01', index, pieces: pieces.length, data })
    }
    await fixture.operate('board.commit', { transfer: 'images-01', pieces: pieces.length })
    const seen: unknown[] = []
    fixture.beforeRequest.current = async (request) => {
      if (request.kind === 'apply-edit') seen.push(request.files)
    }
    await drawBox(fixture, board.id, 'Caption', 200)
    assert.deepEqual(seen, [{}])
    const scene = await openScene(fixture, board.id)
    assert.equal((scene.files.f1 as { dataURL: string }).dataURL, dataURL, 'the image is still on the board')
  } finally {
    fixture.dispose()
  }
})

test('canvas_open shows the board only in a door that is open', async () => {
  const fixture = await workerFixture()
  try {
    const closed = await fixture.tool('canvas_open', { board: 'Plans' })
    assert.equal(closed.isError, false)
    assert.equal(closed.structured.revealed, false)
    assert.ok(!fixture.main.emitted.some((event) => event.topic === 'board.show'))

    const id = (closed.structured.board as { id: string }).id
    await openScene(fixture, id)
    const open = await fixture.tool('canvas_open', { board: 'Plans' })
    assert.equal(open.structured.revealed, true)
    assert.deepEqual(fixture.main.emitted.filter((event) => event.topic === 'board.show').at(-1)?.payload, { id })
  } finally {
    fixture.dispose()
  }
})

test('canvas_import brings a whole .excalidraw file in as a board of its own', async () => {
  const fixture = await workerFixture()
  try {
    const file = {
      type: 'excalidraw',
      version: 2,
      source: 'https://excalidraw.com',
      elements: [
        {
          id: 'old1',
          type: 'rectangle',
          x: 10,
          y: 20,
          width: 200,
          height: 80,
          angle: 0,
          version: 4,
          versionNonce: 99,
          isDeleted: false,
          groupIds: [],
          boundElements: null,
        },
      ],
      appState: { viewBackgroundColor: '#fff9db' },
      files: {},
    }
    const imported = await fixture.tool('canvas_import', { board: 'Old architecture', scene: file })
    assert.equal(imported.isError, false, JSON.stringify(imported.structured))
    const listed = await fixture.read<{ boards: CanvasBoardSummary[] }>('boards.list', {})
    const board = listed.boards.find((row) => row.name === 'Old architecture')
    assert.ok(board)
    const scene: BoardScene = await openScene(fixture, board.id)
    assert.equal(scene.elements.filter((element) => !element.isDeleted).length, 1)

    const mermaid = await fixture.tool('canvas_import', { board: 'Flow', mermaid: 'flowchart TD\n  A --> B' })
    assert.equal(mermaid.isError, false, JSON.stringify(mermaid.structured))
  } finally {
    fixture.dispose()
  }
})

test('canvas_screenshot answers an image', async () => {
  const fixture = await workerFixture({ imageBytes: 200_000 })
  try {
    await drawBox(fixture, 'Picture', 'Box')
    const shot = await fixture.tool('canvas_screenshot', { board: 'Picture' })
    assert.equal(shot.isError, false, JSON.stringify(shot.structured))
    const image = shot.content.find((block) => (block as { type: string }).type === 'image') as {
      data: string
      mimeType: string
    }
    assert.equal(image.mimeType, 'image/png')
    assert.equal(Buffer.from(image.data, 'base64').length, 200_000)
  } finally {
    fixture.dispose()
  }
})

test('the boards outlive the worker', async () => {
  const fixture = await workerFixture()
  try {
    const drawn = await drawBox(fixture, 'Kept', 'Still here')
    const dataDir = fixture.main.host.getModuleDataDir()
    const { activate } = await import('../extension/src/main')
    const { createFakeMainHost } = await import('@builddog/extension-sdk/testing')
    const { manifest } = await import('./manifest')
    const again = createFakeMainHost({ manifest, dataDir })
    activate(again.host)
    const described = await again.tools.call('canvas_describe', { board: drawn.board.id })
    assert.match(JSON.stringify(described.structuredContent), /Still here/)
  } finally {
    fixture.dispose()
  }
})
