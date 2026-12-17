import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CANVAS_HUMAN_INPUT_THROTTLE_MS,
  CANVAS_TEXT_CARET_GRACE_MS,
  canApplyBufferedPush,
  canvasCommitOutcome,
  canvasFilesToAdd,
  claimHeld,
  elementsToCommit,
  filesToCommit,
  type HeldVersions,
  isCanvasBusy,
  isCanvasGestureBusy,
  noteHeld,
  releaseClaim,
  shouldApplyCanvasPush,
  shouldNoteHumanInput,
} from '../extension/src/door/sync'

test('an idle editor is not busy, and neither is a missing one', () => {
  assert.equal(isCanvasBusy({ cursorButton: 'up' }), false)
  assert.equal(isCanvasBusy({}), false)
  assert.equal(isCanvasBusy(null), false)
  assert.equal(isCanvasBusy(undefined), false)
})

test('every gesture that the editor can be in the middle of counts as busy', () => {
  const shape = { id: 'a' }
  assert.equal(isCanvasBusy({ newElement: shape }), true, 'drawing a shape')
  assert.equal(isCanvasBusy({ resizingElement: shape }), true, 'resizing one')
  assert.equal(isCanvasBusy({ editingTextElement: shape }), true, 'a caret in a label')
  assert.equal(isCanvasBusy({ multiElement: shape }), true, 'clicking through a polyline')
  assert.equal(isCanvasBusy({ selectionElement: shape }), true, 'a rubber band')
  assert.equal(isCanvasBusy({ editingLinearElement: shape }), true, 'dragging an arrow point')
  assert.equal(isCanvasBusy({ selectedElementsAreBeingDragged: true }), true, 'dragging a selection')
  assert.equal(isCanvasBusy({ isResizing: true }), true)
  assert.equal(isCanvasBusy({ isRotating: true }), true)
  assert.equal(isCanvasBusy({ isCropping: true }), true)
  // The pointer being down is the catch-all: a pan and a lasso that has not
  // moved yet set none of the fields above.
  assert.equal(isCanvasBusy({ cursorButton: 'down' }), true, 'the pointer is down')
})

test('a null element field is not a gesture', () => {
  assert.equal(
    isCanvasBusy({
      newElement: null,
      resizingElement: null,
      editingTextElement: null,
      multiElement: null,
      selectionElement: null,
      editingLinearElement: null,
      selectedElementsAreBeingDragged: false,
      isResizing: false,
      isRotating: false,
      isCropping: false,
      cursorButton: 'up',
    }),
    false,
  )
})

test('a change at or below the revision on screen is dropped', () => {
  assert.equal(shouldApplyCanvasPush(4, 3), true)
  assert.equal(shouldApplyCanvasPush(3, 3), false, 'the same change twice is still the same change')
  assert.equal(shouldApplyCanvasPush(2, 3), false, 'and an older one would undo a newer one')
})

test('only the elements that the worker does not hold as they are go out', () => {
  const held: HeldVersions = new Map()
  const a = { id: 'a', version: 1, versionNonce: 10 }
  const b = { id: 'b', version: 3, versionNonce: 20 }
  noteHeld(held, [a, b])
  assert.deepEqual(elementsToCommit([a, b], held), [], 'what the worker sent does not go back')
  const moved = { ...a, version: 2, versionNonce: 11 }
  const fresh = { id: 'c', version: 1, versionNonce: 5 }
  assert.deepEqual(elementsToCommit([moved, b, fresh], held), [moved, fresh])
  const sameNumber = { ...b, versionNonce: 21 }
  assert.deepEqual(elementsToCommit([sameNumber], held), [sameNumber], 'the nonce tells two edits apart')
})

test('a failed commit puts its own claim back, and never somebody else’s', () => {
  const held: HeldVersions = new Map()
  const a1 = { id: 'a', version: 1, versionNonce: 1 }
  noteHeld(held, [a1])
  const a2 = { id: 'a', version: 2, versionNonce: 2 }
  const b1 = { id: 'b', version: 1, versionNonce: 3 }
  const before = claimHeld(held, [a2, b1])
  assert.deepEqual(elementsToCommit([a2, b1], held), [], 'claimed before the round trip')
  releaseClaim(held, [a2, b1], before)
  assert.deepEqual(elementsToCommit([a2, b1], held), [a2, b1], 'and sent again by the next commit')

  const claim = claimHeld(held, [a2])
  const a3 = { id: 'a', version: 3, versionNonce: 4 }
  noteHeld(held, [a3])
  releaseClaim(held, [a2], claim)
  assert.deepEqual(elementsToCommit([a3], held), [], 'a newer claim made while this was away stands')
})

test('a commit carries only the files that its elements name and that were not sent', () => {
  const files = { f1: { id: 'f1' }, f2: { id: 'f2' }, f3: { id: 'f3' } }
  assert.deepEqual(filesToCommit([{ fileId: 'f1' }, { fileId: 'f2' }, {}], files, new Set(['f2'])), {
    f1: { id: 'f1' },
  })
  assert.deepEqual(filesToCommit([{ fileId: 'gone' }], files, new Set()), {})
})

test('only files that the editor is missing are added', () => {
  const push = { a: { id: 'a' }, b: { id: 'b' }, c: null as unknown as Record<string, unknown> }
  assert.deepEqual(canvasFilesToAdd(push, { a: { id: 'a' } }), [{ id: 'b' }])
  assert.deepEqual(canvasFilesToAdd(push, { a: {}, b: {} }), [], 'nothing new is nothing to do')
  assert.deepEqual(canvasFilesToAdd({}, {}), [])
})

test('the note that the person is drawing is throttled, and the first one always goes', () => {
  assert.equal(shouldNoteHumanInput(1_000, null), true)
  assert.equal(shouldNoteHumanInput(1_100, 1_000), false)
  assert.equal(shouldNoteHumanInput(1_000 + CANVAS_HUMAN_INPUT_THROTTLE_MS, 1_000), true)
})

test('a gesture holds a change, and a caret holds it only for a while', () => {
  const shape = { id: 'a' }
  const now = 100_000
  const held = { busy: { selectedElementsAreBeingDragged: true }, bufferedAt: 0, now }
  assert.equal(canApplyBufferedPush(held), false, 'a drag holds it however long it has waited')

  const idle = { busy: { cursorButton: 'up' as const }, bufferedAt: now, now }
  assert.equal(canApplyBufferedPush(idle), true, 'an idle editor takes it at once')

  const caret = { busy: { editingTextElement: shape }, bufferedAt: now - 1_000, now }
  assert.equal(canApplyBufferedPush(caret), false, 'a caret that has just appeared still holds it')
  assert.equal(
    canApplyBufferedPush({ ...caret, bufferedAt: now - CANVAS_TEXT_CARET_GRACE_MS }),
    true,
    'a caret does not hold a change for good, whether or not anyone is typing into it',
  )
  assert.equal(canApplyBufferedPush({ ...idle, busy: null }), false, 'with no editor there is nothing to apply to')
})

test('a caret is not a gesture, and every gesture still is', () => {
  const shape = { id: 'a' }
  assert.equal(isCanvasGestureBusy({ editingTextElement: shape }), false)
  assert.equal(isCanvasBusy({ editingTextElement: shape }), true)
  for (const state of [
    { newElement: shape },
    { resizingElement: shape },
    { multiElement: shape },
    { selectionElement: shape },
    { editingLinearElement: shape },
    { selectedElementsAreBeingDragged: true },
    { isResizing: true },
    { isRotating: true },
    { isCropping: true },
    { cursorButton: 'down' as const },
  ]) {
    assert.equal(isCanvasGestureBusy(state), true, JSON.stringify(state))
  }
})

test('a commit answer is stale, a reconcile, or an acceptance', () => {
  assert.deepEqual(canvasCommitOutcome({ revision: 4, elements: null }, 4), { kind: 'stale' })
  assert.deepEqual(canvasCommitOutcome({ revision: 3, elements: [] }, 4), { kind: 'stale' })
  assert.deepEqual(canvasCommitOutcome({ revision: 5, elements: [{}] }, 4), { kind: 'reconcile' })
  assert.deepEqual(canvasCommitOutcome({ revision: 5, elements: null }, 4), { kind: 'accepted', revision: 5 })
})
