// The door's decisions, with the editor and React taken out of them.
//
// Three questions decide whether the person and an agent can draw on one board
// without fighting, and all three are easy to get subtly wrong inside an
// effect: is the person mid-gesture, which elements are the person's own
// changes rather than the worker's coming back, and what to do with the answer
// to a commit. They are pure functions here so that they can be tested against
// plain objects. The editor cannot be mounted in a Node test, and a rule that
// can only be exercised by hand is a rule that drifts.

/**
 * The slice of the editor's `AppState` that says "the person is in the middle
 * of something". Declared structurally, and every field is optional: this is
 * read off a live object that the editor owns, and a field that the library
 * renames in a minor release must leave the predicate answering `false` rather
 * than throwing. Each name was checked against the shipped `AppState` type.
 */
export type CanvasBusyState = {
  /** A shape being drawn right now. */
  newElement?: unknown
  resizingElement?: unknown
  /** A text element with a caret in it. */
  editingTextElement?: unknown
  /** A multi-point line mid-click-through. */
  multiElement?: unknown
  /** The rubber band of a drag-select. */
  selectionElement?: unknown
  editingLinearElement?: unknown
  selectedElementsAreBeingDragged?: boolean
  isResizing?: boolean
  isRotating?: boolean
  isCropping?: boolean
  cursorButton?: 'up' | 'down'
}

/**
 * Whether the person is holding the board.
 *
 * The ruling that this encodes is that the person always wins. A remote change
 * applied mid-gesture moves the ground under a drag: the element being dragged
 * is replaced by its remote twin, and the pointer is suddenly holding nothing.
 * So a change that arrives during one is held rather than applied.
 * `cursorButton` catches the gestures that set no element field at all, such
 * as a pan or a lasso that has not moved yet.
 */
export function isCanvasBusy(state: CanvasBusyState | null | undefined): boolean {
  if (!state) return false
  return Boolean(state.editingTextElement || isCanvasGestureBusy(state))
}

/**
 * Everything that makes the board busy EXCEPT a caret sitting in a text
 * element.
 *
 * The two are not the same kind of busy. A drag, a resize or a half-drawn
 * shape is a gesture with an end: the pointer comes up and the change applies.
 * A caret has no end. Somebody can leave one in a label and go to lunch, and a
 * change held behind it would be held for good.
 */
export function isCanvasGestureBusy(state: CanvasBusyState | null | undefined): boolean {
  if (!state) return false
  return Boolean(
    state.newElement ||
      state.resizingElement ||
      state.multiElement ||
      state.selectionElement ||
      state.editingLinearElement ||
      state.selectedElementsAreBeingDragged ||
      state.isResizing ||
      state.isRotating ||
      state.isCropping ||
      state.cursorButton === 'down',
  )
}

/** How often a held change asks again whether the person has let go. */
export const CANVAS_PUSH_RETRY_MS = 1_000

/** How long a text caret alone may hold a change before it is applied anyway. */
export const CANVAS_TEXT_CARET_GRACE_MS = 5_000

export type CanvasBufferedPushInput = {
  /** The editor's live app state, or null when there is no editor yet. */
  busy: CanvasBusyState | null | undefined
  /** When the change was first held. */
  bufferedAt: number
  now: number
}

/**
 * Whether a held change may go in now.
 *
 * The gesture rule stands: a change applied mid-drag replaces the element
 * under the pointer, so a drag, a resize or a half-drawn shape holds it until
 * the pointer comes up.
 *
 * A text caret is not that kind of busy, so after the grace period the change
 * goes in whether or not anyone is typing. `reconcileElements` keeps the LOCAL
 * copy of the element being edited, which is exactly the element that the
 * caret is in, so nothing of theirs is taken. The grace is timed from when the
 * change was held rather than from the last keystroke, because the editor
 * reports a change often enough while a text editor is open that "idle" would
 * never arrive.
 */
export function canApplyBufferedPush(input: CanvasBufferedPushInput): boolean {
  if (!input.busy) return false
  if (!isCanvasBusy(input.busy)) return true
  if (isCanvasGestureBusy(input.busy)) return false
  return input.now - input.bufferedAt >= CANVAS_TEXT_CARET_GRACE_MS
}

/**
 * Whether a change at a revision still has something to say to a door that is
 * at `appliedRevision`. One at or below it is the same data or older, and
 * applying it would undo a newer one.
 */
export function shouldApplyCanvasPush(revision: number, appliedRevision: number): boolean {
  return revision > appliedRevision
}

/** What a door does with the answer to its own commit. */
export type CanvasCommitOutcome =
  /** A newer change landed while this was in flight, so the answer says nothing new. */
  | { kind: 'stale' }
  /** The board holds elements that the door does not: apply them as a change from the worker. */
  | { kind: 'reconcile' }
  /** The worker took what was sent, and what is on screen IS that revision. */
  | { kind: 'accepted'; revision: number }

export function canvasCommitOutcome(
  reply: { revision: number; elements: unknown[] | null },
  appliedRevision: number,
): CanvasCommitOutcome {
  // The answer may not drag the revision backwards. A change from the worker
  // is refused on exactly this test, and a commit's reply is no different.
  if (reply.revision <= appliedRevision) return { kind: 'stale' }
  if (reply.elements) return { kind: 'reconcile' }
  return { kind: 'accepted', revision: reply.revision }
}

// ------------------------------------------------------------ the echo guard
//
// The door remembers which version of each element the worker holds, as far as
// the door knows. An element whose version on screen is a different one is a
// change of the person's that the worker has not had yet, and only those are
// sent. That is the echo guard in both directions: the door's own commit does
// not go out again, and neither does the `onChange` that the editor fires as a
// result of applying a change from the worker.

type Versioned = { id: string; version?: unknown; versionNonce?: unknown }

/** The versions that the worker holds, by element id. */
export type HeldVersions = Map<string, string>

/** One string for an element's version. The nonce tells apart two edits that reached the same number. */
export function versionKey(element: Versioned): string {
  return `${String(element.version ?? 0)}:${String(element.versionNonce ?? 0)}`
}

/**
 * Record elements as the worker holds them.
 *
 * Called BEFORE the editor reconciles them, because the reconcile mutates
 * these very objects: `syncInvalidIndices` bumps the version of an element
 * that it gives a fractional index. Recording what the worker sent rather than
 * what ended up on screen leaves that adjustment looking like an unsent change,
 * which the commit that is already debouncing sends once.
 */
export function noteHeld(held: HeldVersions, elements: readonly Versioned[]): void {
  for (const element of elements) held.set(element.id, versionKey(element))
}

/** The elements on screen that the worker does not hold as they are. */
export function elementsToCommit<T extends Versioned>(elements: readonly T[], held: HeldVersions): T[] {
  return elements.filter((element) => held.get(element.id) !== versionKey(element))
}

/**
 * Claim the elements of a commit as held before it goes out, so that a change
 * arriving while it is in flight compares against what is being sent. Answers
 * what each id held before, which {@link releaseClaim} puts back if the commit
 * does not land.
 */
export function claimHeld(held: HeldVersions, elements: readonly Versioned[]): Map<string, string | undefined> {
  const before = new Map<string, string | undefined>()
  for (const element of elements) {
    before.set(element.id, held.get(element.id))
    held.set(element.id, versionKey(element))
  }
  return before
}

/**
 * Put back what a failed commit claimed. Only where the claim still stands:
 * if something else claimed an element while this call was away, that claim
 * is the newer truth and stays.
 */
export function releaseClaim(
  held: HeldVersions,
  sent: readonly Versioned[],
  before: ReadonlyMap<string, string | undefined>,
): void {
  for (const element of sent) {
    if (held.get(element.id) !== versionKey(element)) continue
    const previous = before.get(element.id)
    if (previous === undefined) held.delete(element.id)
    else held.set(element.id, previous)
  }
}

/**
 * The files that a commit carries: those that its elements name and that the
 * worker has not been sent yet.
 */
export function filesToCommit(
  elements: readonly object[],
  editorFiles: Readonly<Record<string, unknown>>,
  sentFiles: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const element of elements) {
    const fileId = (element as { fileId?: unknown }).fileId
    if (typeof fileId !== 'string' || sentFiles.has(fileId)) continue
    const file = editorFiles[fileId]
    if (file) out[fileId] = file
  }
  return out
}

/**
 * The files in a change that the editor does not hold yet.
 *
 * `addFiles` does nothing for a file id that the editor already has, so this
 * is about cost rather than correctness: an image-heavy board would otherwise
 * decode every data URL again on every change.
 */
export function canvasFilesToAdd(
  pushFiles: Readonly<Record<string, unknown>> | undefined,
  editorFiles: Readonly<Record<string, unknown>>,
): unknown[] {
  const out: unknown[] = []
  for (const [id, file] of Object.entries(pushFiles ?? {})) {
    if (!file || typeof file !== 'object') continue
    if (editorFiles[id]) continue
    out.push(file)
  }
  return out
}

/**
 * A throttle that answers rather than schedules.
 *
 * The note that the person is drawing is fire-and-forget on every pointer
 * down, and a scheduling throttle would leave a timer to cancel on unmount for
 * a call whose whole point is that nothing waits on it. So the caller keeps
 * the last-sent time and asks. It is two seconds rather than the app's half
 * second because each note is one of the frame's 120 messages in ten seconds.
 */
export const CANVAS_HUMAN_INPUT_THROTTLE_MS = 2_000

export function shouldNoteHumanInput(now: number, lastNotedAt: number | null): boolean {
  return lastNotedAt === null || now - lastNotedAt >= CANVAS_HUMAN_INPUT_THROTTLE_MS
}

/** How long the door waits after the last change before it commits. */
export const CANVAS_COMMIT_DEBOUNCE_MS = 400
