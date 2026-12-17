import { isRecord } from './records'
import { canvasFail, canvasOk, type CanvasElement, type CanvasResult } from './types'
import { copy } from './words'

// What the door sends, checked before the worker writes it: a board that is
// not named gets `not_found`, and one that sends half a megabyte of nothing
// gets `too_large`. Neither reaches the disk.

/** A scene past this is not a drawing anyone is working on. */
const MAX_COMMIT_ELEMENTS = 20_000
/** And past this the drawing itself is not one that should cross an IPC boundary. */
const MAX_COMMIT_ELEMENT_BYTES = 25 * 1024 * 1024
/** One embedded image. Past this it is a photograph somebody dropped on a diagram. */
const MAX_COMMIT_FILE_BYTES = 15 * 1024 * 1024
/** The whole commit: the drawing and everything embedded in it, together. */
const MAX_COMMIT_TOTAL_BYTES = 40 * 1024 * 1024

function megabytes(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`
}

/**
 * The elements a commit carries, checked for shape and for size.
 *
 * Only the four fields the merge acts on are required; everything else on an
 * element is the editor's and rides along untouched (see `CanvasElement`). The
 * serialized size is measured once, here, because the service's next step is
 * writing it into the project.
 */
function elementsOf(input: unknown): CanvasResult<{ elements: CanvasElement[]; bytes: number }> {
  if (!Array.isArray(input)) return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.aCommitMustCarryAn)
  if (input.length > MAX_COMMIT_ELEMENTS) {
    return canvasFail('too_large', copy.shared.canvas.commitChecks.aBoardMayHoldAt(MAX_COMMIT_ELEMENTS, input.length))
  }
  const elements: CanvasElement[] = []
  for (const candidate of input) {
    if (!isRecord(candidate)) return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.everyElementMustBeAn)
    if (typeof candidate.id !== 'string' || candidate.id.length === 0) {
      return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.everyElementMustCarryAn)
    }
    if (typeof candidate.type !== 'string')
      return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.everyElementMustCarryA)
    if (typeof candidate.version !== 'number' || !Number.isFinite(candidate.version)) {
      return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.elementHasNoVersionTo(candidate.id))
    }
    if (typeof candidate.versionNonce !== 'number' || !Number.isFinite(candidate.versionNonce)) {
      return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.elementHasNoVersionNonceTo(candidate.id))
    }
    elements.push(candidate as CanvasElement)
  }
  let size = 0
  try {
    size = JSON.stringify(elements).length
  } catch {
    // Circular, or something with a throwing toJSON: it could not be written
    // to the project either.
    return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.thisSceneCouldNotBe)
  }
  if (size > MAX_COMMIT_ELEMENT_BYTES) {
    return canvasFail(
      'too_large',
      copy.shared.canvas.commitChecks.theDrawingItselfIsOver(megabytes(size), megabytes(MAX_COMMIT_ELEMENT_BYTES)),
    )
  }
  return canvasOk({ elements, bytes: size })
}

/**
 * The blobs a commit carries: every image pasted onto the board, base64 and all.
 *
 * Measured and capped like the elements, and for the same reason — this is the
 * step before a write into somebody's project, and the file the merge produces
 * is add-only, so an image that arrives once is in the board for good. Per file
 * as well as in total, because the total alone would let one enormous image
 * through on an otherwise empty board.
 */
function filesOf(input: unknown): CanvasResult<{ files: Record<string, unknown>; bytes: number }> {
  if (!isRecord(input)) return canvasOk({ files: {}, bytes: 0 })
  let total = 0
  for (const [id, value] of Object.entries(input)) {
    let size: number
    try {
      size = JSON.stringify(value)?.length ?? 0
    } catch {
      return canvasFail('invalid_scene', copy.shared.canvas.commitChecks.theEmbeddedFileCouldNot(id))
    }
    if (size > MAX_COMMIT_FILE_BYTES) {
      return canvasFail(
        'too_large',
        copy.shared.canvas.commitChecks.theEmbeddedFileIsOver(id, megabytes(size), megabytes(MAX_COMMIT_FILE_BYTES)),
      )
    }
    total += size
  }
  if (total > MAX_COMMIT_TOTAL_BYTES) {
    return canvasFail(
      'too_large',
      copy.shared.canvas.commitChecks.theImagesOnThisBoard(megabytes(total), megabytes(MAX_COMMIT_TOTAL_BYTES)),
    )
  }
  return canvasOk({ files: input, bytes: total })
}

function recordOf(input: unknown): Record<string, unknown> {
  return isRecord(input) ? input : {}
}

export type CanvasCommitInput = {
  id: string
  /** The door that sent it, so that its own change is not pushed back to it. */
  door: string
  baseRevision: number
  elements: CanvasElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

/**
 * A commit as the door sent it, checked for shape and size before it reaches
 * the service. It carries only the elements that changed since the door last
 * heard from the worker, and only the files that are new.
 */
export function canvasCommitOf(input: unknown): CanvasResult<CanvasCommitInput> {
  if (!isRecord(input) || typeof input.id !== 'string' || input.id.length === 0) {
    return canvasFail('not_found', copy.shared.canvas.commitChecks.thisCallCarriedNoBoard)
  }
  const record = input
  const elements = elementsOf(record.elements)
  if (!elements.ok) return elements
  const files = filesOf(record.files)
  if (!files.ok) return files
  const total = elements.value.bytes + files.value.bytes
  if (total > MAX_COMMIT_TOTAL_BYTES) {
    return canvasFail(
      'too_large',
      copy.shared.canvas.commitChecks.thisBoardComesToWith(megabytes(total), megabytes(MAX_COMMIT_TOTAL_BYTES)),
    )
  }
  const baseRevision =
    typeof record.baseRevision === 'number' && Number.isFinite(record.baseRevision) ? record.baseRevision : 0
  return canvasOk({
    id: record.id as string,
    door: typeof record.door === 'string' ? record.door : '',
    baseRevision,
    elements: elements.value.elements,
    appState: recordOf(record.appState),
    files: files.value.files,
  })
}
