// The door's client on the SDK's fake frame, reaching the worker on its fake
// host: a large board comes in pieces and a large commit goes out in pieces,
// and the door never sends more than the frame allows in ten seconds.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createFakeFrameHost, createFakeMainHost } from '@builddog/extension-sdk/testing'

import { createDoorClient, DOOR_SENDS_PER_WINDOW } from '../extension/src/door/client'
import type { BoardCommit, BoardCommitReply, BoardScene } from '../extension/src/shared/contract'
import type { CanvasElement } from '../extension/src/shared/types'
import { activate } from '../extension/src/main'
import { manifest } from './manifest'

function setup() {
  const main = createFakeMainHost({ manifest })
  activate(main.host)
  const frame = createFakeFrameHost({ manifest, main })
  const studio = frame.studio({ point: 'doors', id: 'canvas' })
  return { main, studio }
}

test('a board larger than a message goes out and comes back whole', async () => {
  const { main, studio } = setup()
  try {
    const client = createDoorClient(studio)
    const made = await client.operate('boards.create', { name: 'Pictures' })
    assert.ok(made.ok)
    const id = made.value.board.id
    const dataURL = `data:image/png;base64,${Buffer.alloc(120_000, 9).toString('base64')}`
    const commit: BoardCommit = {
      id,
      door: 'd1',
      baseRevision: 0,
      elements: [
        { id: 'img', type: 'image', x: 0, y: 0, version: 1, versionNonce: 1, isDeleted: false, fileId: 'f1' },
      ] as unknown as CanvasElement[],
      appState: {},
      files: { f1: { id: 'f1', mimeType: 'image/png', dataURL, created: 1 } },
    }
    const sendable = await client.send(commit)
    assert.ok(sendable.ok)
    assert.ok('transfer' in sendable.value, 'sent in pieces')
    const answer = await client.operate('board.commit', sendable.value)
    assert.ok(answer.ok, JSON.stringify(answer))
    const reply = await client.receive<BoardCommitReply>(answer.value)
    assert.ok(reply.ok)
    assert.equal(reply.value.elements, null)

    const opened = await client.read('board.open', { id, door: 'd2' })
    assert.ok(opened.ok)
    const scene = await client.receive<BoardScene>(opened.value)
    assert.ok(scene.ok)
    assert.equal((scene.value.files.f1 as { dataURL: string }).dataURL, dataURL)
  } finally {
    main.dispose()
  }
})

test('the door waits for room rather than sending past the frame’s limit', async () => {
  let clock = 0
  const slept: number[] = []
  const sent: number[] = []
  const studio = {
    methods: () => ({
      read: async () => {
        sent.push(clock)
        return { ok: true as const, result: { boards: [] } }
      },
      operate: async () => ({ ok: true as const, result: {} }),
    }),
  }
  const client = createDoorClient(studio as never, {
    now: () => clock,
    sleep: async (ms) => {
      slept.push(ms)
      clock += ms
    },
  })
  for (let call = 0; call < DOOR_SENDS_PER_WINDOW + 5; call++) await client.read('boards.list', {})
  assert.ok(slept.length > 0, 'it waited')
  for (const at of sent) {
    const inWindow = sent.filter((other) => other > at - 10_000 && other <= at).length
    assert.ok(inWindow <= DOOR_SENDS_PER_WINDOW)
  }
})

test('a refusal that says to try again is tried again, and any other is answered', async () => {
  let tries = 0
  const studio = {
    methods: () => ({
      read: async () => {
        tries += 1
        return tries < 3
          ? { ok: false as const, code: 'rate_limited', message: 'Too many.' }
          : { ok: true as const, result: { boards: [] } }
      },
      operate: async () => ({ ok: false as const, code: 'not_found', message: 'Gone.' }),
    }),
  }
  const client = createDoorClient(studio as never, { sleep: async () => {} })
  const listed = await client.read('boards.list', {})
  assert.equal(listed.ok, true)
  assert.equal(tries, 3)
  const renamed = await client.operate('boards.rename', { id: 'b1', name: 'x' })
  assert.deepEqual(renamed, { ok: false, code: 'not_found', message: 'Gone.' })
})

test('an operate that may have run is not tried again, so a board is never made twice', async () => {
  for (const code of ['timeout', 'unavailable']) {
    let tries = 0
    const studio = {
      methods: () => ({
        read: async () => ({ ok: true as const, result: {} }),
        operate: async () => {
          tries += 1
          return { ok: false as const, code, message: 'No answer.' }
        },
      }),
    }
    const client = createDoorClient(studio as never, { sleep: async () => {} })
    const made = await client.operate('boards.create', {})
    assert.equal(made.ok, false)
    assert.equal(tries, 1, code)
  }
})
