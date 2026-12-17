// The focus that a press into the frame causes must not end the editor's gesture.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { FOCUS_AFTER_PRESS_MS, keepGestureThroughFocus } from '../extension/src/door/focusGesture'

/** A window stand-in, with the editor's own focus listener added after ours, as it is in the door. */
function setup() {
  let clock = 1_000
  const win = new EventTarget()
  const release = keepGestureThroughFocus(win, () => clock)
  let editorSawFocus = 0
  win.addEventListener('focus', () => {
    editorSawFocus += 1
  })
  return {
    win,
    release,
    advance: (ms: number) => {
      clock += ms
    },
    focus: () => win.dispatchEvent(new Event('focus')),
    editorSawFocus: () => editorSawFocus,
  }
}

test('the focus that follows a press is kept from the editor', () => {
  const frame = setup()
  frame.win.dispatchEvent(new Event('pointerdown'))
  frame.advance(5)
  frame.focus()
  assert.equal(frame.editorSawFocus(), 0)
})

test('a focus with no press before it reaches the editor', () => {
  const frame = setup()
  frame.focus()
  assert.equal(frame.editorSawFocus(), 1)
})

test('a focus after the pointer came up, or long after the press, reaches the editor', () => {
  const frame = setup()
  frame.win.dispatchEvent(new Event('pointerdown'))
  frame.win.dispatchEvent(new Event('pointerup'))
  frame.focus()
  assert.equal(frame.editorSawFocus(), 1)

  frame.win.dispatchEvent(new Event('pointerdown'))
  frame.advance(FOCUS_AFTER_PRESS_MS + 1)
  frame.focus()
  assert.equal(frame.editorSawFocus(), 2)
})

test('only the first focus after a press is held back', () => {
  const frame = setup()
  frame.win.dispatchEvent(new Event('pointerdown'))
  frame.focus()
  frame.focus()
  assert.equal(frame.editorSawFocus(), 1)
})

test('released, it holds nothing back', () => {
  const frame = setup()
  frame.release()
  frame.win.dispatchEvent(new Event('pointerdown'))
  frame.focus()
  assert.equal(frame.editorSawFocus(), 1)
})
