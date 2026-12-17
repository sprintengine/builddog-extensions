import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createPieceStore } from '../extension/src/shared/pieces'
import {
  fitsInline,
  fromPieces,
  TRANSFER_INLINE_BYTES,
  TRANSFER_PIECE_CHARS,
  toPieces,
  utf8Length,
} from '../extension/src/shared/transfer'

test('a value goes into pieces and comes back the same, whatever its characters', () => {
  const value = { text: 'Ünïcødé ✏️ 你好 '.repeat(20_000), list: [1, 2, 3] }
  const pieces = toPieces(value)
  assert.ok(pieces.length > 1)
  assert.ok(pieces.every((piece) => piece.length <= TRANSFER_PIECE_CHARS))
  assert.deepEqual(fromPieces(pieces), value)
})

test('the UTF-8 length is counted without the bytes', () => {
  for (const text of ['', 'abc', 'é', '✏️', '你好', '😀x']) {
    assert.equal(utf8Length(text), Buffer.byteLength(text, 'utf8'), text)
  }
  assert.equal(fitsInline('a'.repeat(TRANSFER_INLINE_BYTES - 2)), true)
  assert.equal(fitsInline('a'.repeat(TRANSFER_INLINE_BYTES)), false)
})

test('held pieces are let go once the last one is fetched, or once they are old', () => {
  let clock = 0
  let ids = 0
  const store = createPieceStore({
    now: () => clock,
    randomId: () => {
      ids += 1
      return `transfer-${ids}`
    },
  })
  assert.deepEqual(store.send({ small: true }), { inline: { small: true } })
  const big = { blob: 'x'.repeat(100_000) }
  const ticket = store.send(big)
  assert.ok('transfer' in ticket)
  const parts: string[] = []
  for (let index = 0; index < ticket.pieces; index++) parts.push(store.get(ticket.transfer, index) as string)
  assert.deepEqual(fromPieces(parts), big)
  assert.ok(store.get(ticket.transfer, 0) === undefined, 'gone after the last piece')

  const again = store.send(big)
  assert.ok('transfer' in again)
  clock += 10 * 60 * 1000
  store.send({ blob: 'y'.repeat(100_000) })
  assert.ok(store.get(again.transfer, 0) === undefined, 'an abandoned transfer is swept')
})

test('pieces that are put arrive in any order, and a missing one is refused', () => {
  const store = createPieceStore()
  const pieces = toPieces({ blob: 'z'.repeat(90_000) })
  assert.equal(store.put({ transfer: 'upload-01', index: 1, pieces: pieces.length, data: pieces[1] as string }), 1)
  assert.equal(store.take('upload-01').ok, false, 'not every piece arrived')
  for (const [index, data] of pieces.entries()) store.put({ transfer: 'upload-02', index, pieces: pieces.length, data })
  const taken = store.take('upload-02')
  assert.ok(taken.ok)
  assert.deepEqual(taken.value, { blob: 'z'.repeat(90_000) })
  assert.equal(store.put({ transfer: 'upload-03', index: 0, pieces: 2, data: 'a' }), 1)
  assert.equal(store.put({ transfer: 'upload-03', index: 0, pieces: 3, data: 'a' }), null, 'the count may not change')
})
