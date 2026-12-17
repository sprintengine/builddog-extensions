// Keeps the first stroke that the person draws after clicking into the door.
//
// When the frame does not have focus, a press on the board runs in this
// order: the pointer goes down, the editor starts a shape, and only then does
// the browser focus the frame's window. The editor reads a window focus as "a
// pointer up went missing while the window was away", and it ends the gesture
// there, so the shape is dropped before it was drawn. A page that is not in a
// frame already has focus when the pointer goes down, which is why the editor
// never meets this on its own.
//
// The listener below is added before the editor's, and it keeps that one focus
// event from the editor when a pointer went down a moment before and has not
// come up. Any other focus still reaches the editor, so a pointer up that
// really went missing is still cleaned up.

/** How soon after a pointer goes down the focus that it causes arrives. */
export const FOCUS_AFTER_PRESS_MS = 500

export function keepGestureThroughFocus(win: EventTarget, now: () => number = () => performance.now()): () => void {
  let pressedAt: number | null = null
  const onDown = () => {
    pressedAt = now()
  }
  const onUp = () => {
    pressedAt = null
  }
  const onFocus = (event: Event) => {
    const pressed = pressedAt
    pressedAt = null
    if (pressed !== null && now() - pressed <= FOCUS_AFTER_PRESS_MS) event.stopImmediatePropagation()
  }
  const capture = { capture: true }
  win.addEventListener('pointerdown', onDown, capture)
  win.addEventListener('pointerup', onUp, capture)
  win.addEventListener('pointercancel', onUp, capture)
  win.addEventListener('focus', onFocus, capture)
  return () => {
    win.removeEventListener('pointerdown', onDown, capture)
    win.removeEventListener('pointerup', onUp, capture)
    win.removeEventListener('pointercancel', onUp, capture)
    win.removeEventListener('focus', onFocus, capture)
  }
}
