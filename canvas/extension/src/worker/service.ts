// The boards: read, merged, written and pushed. Ported from the app's canvas
// service, with the projects taken out: a board belongs to the machine, is
// named by its id or its name, and is kept by the store in the worker's data
// folder.
//
// How "the person always wins" is enforced, as it was in the app:
//
// - The hidden page computes an agent's edit against a snapshot of the board,
//   outside the board's queue, so the person's save never waits behind an
//   agent's geometry.
// - At the head of the apply step, every id whose version that computation
//   moved (the ones the agent named and the ones the page repaired on its
//   own, such as a shape that gained an arrow) is compared with the board as
//   it now stands. An id whose version or nonce moved under the edit is
//   contested.
// - A contested edit is computed once more, against the board the person
//   left. Contested a second time, the agent is told `interrupted` and nothing
//   is written.
// - Everything else merges: for one id the higher version wins, and ids that
//   only one side has are kept.
//
// The worker may be stopped when it is idle and started again on the next
// call, so nothing here that must outlive it is kept only in memory: the
// scene and its revision are on disk. What is lost on a restart is the
// action log and what each agent last read, which only make a describe
// shorter.

import { randomInt, randomUUID } from 'node:crypto'

import type { BoardChanges, BoardCommitReply, BoardScene, CanvasSignals } from '../shared/contract'
import { summariseChanges } from '../shared/diff'
import { lintScene } from '../shared/lint'
import { dropStaleTombstones, mergeElements } from '../shared/merge'
import { repairBindingPairs } from '../shared/merge-disk'
import { emptyScene, reduceAppState } from '../shared/scene-file'
import { validateEditRequest } from '../shared/skeleton'
import type {
  CanvasActionEntry,
  CanvasBoardState,
  CanvasBoardSummary,
  CanvasEditRequest,
  CanvasEditResult,
  CanvasElement,
  CanvasError,
  CanvasImage,
  CanvasImportRequest,
  CanvasLayoutRequest,
  CanvasPresence,
  CanvasResult,
} from '../shared/types'
import { canvasFail, canvasOk } from '../shared/types'
import { copy } from '../shared/words'
import type { GeometryClient } from './geometry'
import type { BoardRecord, BoardStore } from './store'

/** Who asked. An agent is named on the action log and drawn as a collaborator. */
export type CanvasActor = { kind: 'agent'; readerKey: string; agentName?: string } | { kind: 'human' }

export type CanvasServiceDeps = {
  store: BoardStore
  geometry: GeometryClient
  now: () => number
  /** Send a signal to every open door. */
  emit: <S extends keyof CanvasSignals>(topic: S, payload: CanvasSignals[S]) => void
}

/** The name a board gets when an agent names none and there is no board yet. */
export const DEFAULT_BOARD_NAME = 'Canvas'
/** The name a board made from the sidebar starts with. */
export const NEW_BOARD_NAME = 'Untitled'
/** The longest name a board may have. */
export const BOARD_NAME_MAX = 80
/** The most boards `canvas_list` names. */
export const CANVAS_LIST_MAX_BOARDS = 200

const PRESENCE_LINGER_MS = 1_500
const HUMAN_ACTION_COALESCE_MS = 2_000
const ACTION_LOG_LIMIT = 50
const READ_SNAPSHOT_LIMIT = 16
/** How long a door counts as showing a board after it last said so. */
const DOOR_SEEN_MS = 30 * 60 * 1000

const SCREENSHOT_DEFAULT_EDGE = 1024
const SCREENSHOT_MAX_EDGE = 1600
const SCREENSHOT_MIN_EDGE = 64
const SCREENSHOT_PNG_BUDGET = 600 * 1024
const SCREENSHOT_JPEG_BUDGET = 900 * 1024
const SCREENSHOT_JPEG_QUALITY = 0.8
const SCREENSHOT_RETRY_SCALE = 0.75

type BoardEntry = {
  record: BoardRecord
  elements: CanvasElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
  revision: number
  /** The revision at which each element last changed. */
  changedAt: Map<string, number>
  /** The revision the board was read from disk at: anything older than it is "everything". */
  baseline: number
  /** The doors that have the board open, by the id each door made for itself, and when each last said so. */
  doors: Map<string, number>
  actions: CanvasActionEntry[]
  lastHumanAction: { id: string; at: number } | null
  /** Per reader: the elements as they stood when that reader last looked. */
  readSnapshots: Map<string, CanvasElement[]>
  /** The serial queue's tail. Every apply step joins it; page calls do not. */
  queue: Promise<unknown>
  /** Bumped by every applied change, so a call can tell the board moved under it. */
  mutationSeq: number
}

type ApplyOutcome = { elements: CanvasElement[]; files?: Record<string, unknown> }

function freshNonce(): number {
  return randomInt(2 ** 31)
}

function liveIds(elements: CanvasElement[]): string[] {
  return elements.filter((element) => element.isDeleted !== true).map((element) => element.id)
}

function liveCount(elements: CanvasElement[]): number {
  let count = 0
  for (const element of elements) if (element.isDeleted !== true) count += 1
  return count
}

/** The first of a validation's errors, with the rest folded into its message. */
function firstError(errors: CanvasError[]): CanvasError {
  const [head, ...rest] = errors
  if (rest.length === 0) return head
  const shown = rest.slice(0, 4).map((error) => error.message)
  const more = rest.length - shown.length
  const tail = more > 0 ? [...shown, `... and ${more} more.`] : shown
  return { code: head.code, message: [head.message, ...tail].join(' ') }
}

function sameVersion(a: CanvasElement | undefined, b: CanvasElement | undefined): boolean {
  return Boolean(a && b && a.version === b.version && a.versionNonce === b.versionNonce)
}

/** A name as a person or an agent wrote it, trimmed, without the file suffix an agent may add. */
export function cleanBoardName(input: string): string {
  return input
    .trim()
    .replace(/\.excalidraw$/iu, '')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Names are compared without case, so that "Architecture" finds "architecture". */
function nameKey(name: string): string {
  return cleanBoardName(name).toLocaleLowerCase('en')
}

export function summaryOf(record: BoardRecord): CanvasBoardSummary {
  return { id: record.id, name: record.name, elementCount: record.elementCount, modifiedAt: record.modifiedAt }
}

export function newestFirst<T extends { modifiedAt: number; name: string }>(boards: readonly T[]): T[] {
  return [...boards].sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name))
}

export type CanvasService = ReturnType<typeof createCanvasService>

export function createCanvasService(deps: CanvasServiceDeps) {
  const boards = new Map<string, BoardEntry>()
  /** Loads in flight, so that two calls for one board read it once. */
  const loading = new Map<string, Promise<CanvasResult<BoardEntry>>>()
  let fontWarningLogged = false

  // ------------------------------------------------------------------ names

  async function listBoards(): Promise<CanvasBoardSummary[]> {
    return newestFirst((await deps.store.list()).map(summaryOf))
  }

  /** The record a caller names, by id first and then by name. */
  async function find(nameOrId: string): Promise<BoardRecord | null> {
    const records = await deps.store.list()
    const byId = records.find((record) => record.id === nameOrId.trim())
    if (byId) return byId
    const key = nameKey(nameOrId)
    return records.find((record) => nameKey(record.name) === key) ?? null
  }

  function checkName(input: unknown): CanvasResult<string> {
    if (typeof input !== 'string') return canvasFail('invalid_name', 'A board name must be a string.')
    const name = cleanBoardName(input)
    if (!name) return canvasFail('invalid_name', 'A board needs a name.')
    if (name.length > BOARD_NAME_MAX) {
      return canvasFail('invalid_name', `A board name may be at most ${BOARD_NAME_MAX} characters.`)
    }
    return canvasOk(name)
  }

  /** The first of `base`, `base 2`, `base 3`… that no board has. */
  async function unusedName(base: string): Promise<string> {
    const taken = new Set((await deps.store.list()).map((record) => nameKey(record.name)))
    if (!taken.has(nameKey(base))) return base
    for (let n = 2; ; n += 1) {
      const candidate = `${base} ${n}`
      if (!taken.has(nameKey(candidate))) return candidate
    }
  }

  async function createBoard(input?: string): Promise<CanvasResult<CanvasBoardSummary>> {
    let name: string
    if (input === undefined) {
      name = await unusedName(NEW_BOARD_NAME)
    } else {
      const checked = checkName(input)
      if (!checked.ok) return checked
      if (await find(checked.value)) {
        return canvasFail('invalid_name', `There is already a board called "${checked.value}".`)
      }
      name = checked.value
    }
    const record = await deps.store.create(name, deps.now())
    deps.emit('boards.changed', {})
    return canvasOk(summaryOf(record))
  }

  async function renameBoard(id: string, input: string): Promise<CanvasResult<CanvasBoardSummary>> {
    const checked = checkName(input)
    if (!checked.ok) return checked
    const existing = await find(checked.value)
    if (existing && existing.id !== id) {
      return canvasFail('invalid_name', `There is already a board called "${checked.value}".`)
    }
    const record = await deps.store.update(id, { name: checked.value })
    if (!record) return canvasFail('not_found', 'That board is gone.')
    const entry = boards.get(id)
    if (entry) entry.record.name = record.name
    deps.emit('boards.changed', {})
    return canvasOk(summaryOf(record))
  }

  async function deleteBoard(id: string): Promise<CanvasResult<void>> {
    const entry = boards.get(id)
    // Let a write in flight finish first, so that it cannot put the file back.
    if (entry) await entry.queue.catch(() => undefined)
    const removed = await deps.store.remove(id)
    boards.delete(id)
    if (!removed) return canvasFail('not_found', 'That board is gone.')
    deps.emit('boards.changed', {})
    return canvasOk(undefined)
  }

  /**
   * The board a tool is about. A named board is found by id or by name; one
   * that does not exist is created when `create` is set, and is not found
   * otherwise. An unnamed board is the most recently changed one, because an
   * agent that just drew something and came back means that board; with no
   * boards at all, a mutating tool makes one.
   */
  async function resolveBoard(
    named: string | null,
    options: { create?: boolean } = {},
  ): Promise<CanvasResult<BoardRecord>> {
    if (named) {
      const found = await find(named)
      if (found) return canvasOk(found)
      if (!options.create) {
        return canvasFail(
          'not_found',
          `There is no board "${cleanBoardName(named)}" yet. canvas_open creates it and shows it to the person, or canvas_edit creates it with your first shapes.`,
        )
      }
      const created = await createBoard(named)
      if (!created.ok) return created
      const record = await deps.store.get(created.value.id)
      return record ? canvasOk(record) : canvasFail('not_found', 'That board is gone.')
    }
    const newest = newestFirst(await deps.store.list())[0]
    if (newest) return canvasOk(newest)
    if (!options.create) {
      return canvasFail(
        'not_found',
        'There are no boards yet. canvas_open creates one and shows it to the person, or canvas_edit creates one with your first shapes.',
      )
    }
    return resolveBoard(await unusedName(DEFAULT_BOARD_NAME), options)
  }

  // ----------------------------------------------------------------- loading

  async function load(id: string): Promise<CanvasResult<BoardEntry>> {
    const known = boards.get(id)
    if (known) return canvasOk(known)
    const inFlight = loading.get(id)
    if (inFlight) return inFlight
    const task = (async (): Promise<CanvasResult<BoardEntry>> => {
      const record = await deps.store.get(id)
      if (!record) return canvasFail('not_found', 'That board is gone.')
      const scene = await deps.store.readScene(id)
      if (!scene.ok) return scene
      const entry: BoardEntry = {
        record,
        elements: scene.value.elements,
        appState: scene.value.appState,
        files: scene.value.files,
        revision: record.revision,
        changedAt: new Map(scene.value.elements.map((element) => [element.id, record.revision])),
        baseline: record.revision,
        doors: new Map(),
        actions: [],
        lastHumanAction: null,
        readSnapshots: new Map(),
        queue: Promise.resolve(),
        mutationSeq: 0,
      }
      boards.set(id, entry)
      return canvasOk(entry)
    })()
    loading.set(id, task)
    try {
      return await task
    } finally {
      loading.delete(id)
    }
  }

  function stateOf(entry: BoardEntry): CanvasBoardState {
    return {
      id: entry.record.id,
      name: entry.record.name,
      revision: entry.revision,
      elements: entry.elements,
      appState: entry.appState,
      files: entry.files,
    }
  }

  async function readBoard(id: string): Promise<CanvasResult<CanvasBoardState>> {
    const entry = await load(id)
    return entry.ok ? canvasOk(stateOf(entry.value)) : entry
  }

  function enqueue<T>(entry: BoardEntry, task: () => Promise<T>): Promise<T> {
    const next = entry.queue.then(task, task)
    entry.queue = next.catch(() => undefined)
    return next
  }

  // ----------------------------------------------------------------- writing

  /**
   * The blobs still referenced by something on the board. Tombstones count:
   * an undo brings the element back, and a blob dropped under it would come
   * back as a broken box.
   */
  function referencedFiles(entry: BoardEntry): Record<string, unknown> {
    const ids = new Set<string>()
    for (const element of entry.elements) {
      if (typeof element.fileId === 'string' && element.fileId) ids.add(element.fileId)
    }
    const kept: Record<string, unknown> = {}
    for (const [id, value] of Object.entries(entry.files)) if (ids.has(id)) kept[id] = value
    return kept
  }

  /**
   * Write the board as it now stands under the next revision, and mark each
   * element that differs from `before` as changed at that revision. Answers
   * false, and puts nothing back, when the file could not be written: the
   * caller restores what it changed.
   */
  async function writeBoard(entry: BoardEntry, before: CanvasElement[]): Promise<CanvasResult<void>> {
    const now = deps.now()
    entry.elements = dropStaleTombstones(entry.elements, now)
    entry.files = referencedFiles(entry)
    const written = await deps.store.writeScene(entry.record.id, {
      ...emptyScene(),
      elements: entry.elements,
      appState: entry.appState,
      files: entry.files,
    })
    if (!written.ok) return written
    const revision = entry.revision + 1
    const previous = new Map(before.map((element) => [element.id, element]))
    for (const element of entry.elements) {
      if (!sameVersion(previous.get(element.id), element)) entry.changedAt.set(element.id, revision)
    }
    const present = new Set(entry.elements.map((element) => element.id))
    for (const id of entry.changedAt.keys()) if (!present.has(id)) entry.changedAt.delete(id)
    entry.revision = revision
    entry.mutationSeq += 1
    const record = await deps.store.update(entry.record.id, {
      revision,
      modifiedAt: now,
      elementCount: liveCount(entry.elements),
    })
    if (record) entry.record = record
    return canvasOk(undefined)
  }

  // ---------------------------------------------------------------- presence

  function claim(entry: BoardEntry, presence: CanvasPresence): void {
    deps.emit('board.presence', { id: entry.record.id, ...presence, lingerMs: PRESENCE_LINGER_MS })
  }

  // -------------------------------------------------------------- action log

  function beginAction(entry: BoardEntry, action: string, summary: string, actor: CanvasActor): CanvasActionEntry {
    const logged: CanvasActionEntry = {
      id: randomUUID(),
      action,
      summary,
      status: 'running',
      actor: actor.kind,
      ...(actor.kind === 'agent' && actor.agentName ? { agentName: actor.agentName } : {}),
      startedAt: deps.now(),
    }
    entry.actions.push(logged)
    if (entry.actions.length > ACTION_LOG_LIMIT) entry.actions.splice(0, entry.actions.length - ACTION_LOG_LIMIT)
    return logged
  }

  function finishAction(
    logged: CanvasActionEntry,
    status: CanvasActionEntry['status'],
    detail?: { summary?: string; error?: string },
  ): void {
    logged.status = status
    logged.completedAt = deps.now()
    if (detail?.summary) logged.summary = detail.summary
    if (detail?.error) logged.error = detail.error
  }

  /** The person's saves come every few hundred milliseconds, so one gesture is one line of the log. */
  function recordHumanAction(entry: BoardEntry, summary: string): void {
    const at = deps.now()
    const last = entry.lastHumanAction
    if (last && at - last.at < HUMAN_ACTION_COALESCE_MS) {
      const existing = entry.actions.find((logged) => logged.id === last.id)
      if (existing) {
        existing.summary = summary
        existing.completedAt = at
        entry.lastHumanAction = { id: last.id, at }
        return
      }
    }
    const logged = beginAction(entry, 'canvas_commit', summary, { kind: 'human' })
    finishAction(logged, 'succeeded')
    entry.lastHumanAction = { id: logged.id, at }
  }

  // ---------------------------------------------------------- agent changes

  async function applyAgentWrite(
    entry: BoardEntry,
    outcome: ApplyOutcome,
    actor: CanvasActor,
    touched: string[],
  ): Promise<CanvasResult<void>> {
    const before = entry.elements
    const beforeFiles = entry.files
    const now = deps.now()
    entry.elements = repairBindingPairs(mergeElements(entry.elements, outcome.elements), now, freshNonce)
    if (outcome.files) entry.files = { ...entry.files, ...outcome.files }
    const written = await writeBoard(entry, before)
    if (!written.ok) {
      entry.elements = before
      entry.files = beforeFiles
      return written
    }
    deps.emit('board.changed', { id: entry.record.id, revision: entry.revision })
    if (actor.kind === 'agent') {
      claim(entry, {
        controller: 'agent',
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
        selectedElementIds: touched.slice(0, 200),
      })
      // An agent that just wrote has seen the board it wrote: its next
      // "what changed since I looked" is about the person, not about itself.
      rememberRead(entry, actor.readerKey, entry.elements)
    }
    return canvasOk(undefined)
  }

  /** Whether the board moved under an edit in flight, on an element the edit moved. */
  function contested(entry: BoardEntry, base: CanvasElement[], atStake: Iterable<string>): boolean {
    const baseById = new Map(base.map((element) => [element.id, element]))
    const currentById = new Map(entry.elements.map((element) => [element.id, element]))
    for (const id of atStake) {
      const was = baseById.get(id)
      const now = currentById.get(id)
      if (!was || !now) continue
      if (!sameVersion(was, now)) return true
    }
    return false
  }

  /** The ids the page's output moved, read off the output itself. */
  function bumpedAgainstBase(base: CanvasElement[], produced: CanvasElement[]): string[] {
    const baseById = new Map(base.map((element) => [element.id, element]))
    const out: string[] = []
    for (const element of produced) {
      const was = baseById.get(element.id)
      if (was && !sameVersion(was, element)) out.push(element.id)
    }
    return out
  }

  async function runAgentMutation<T>(
    entry: BoardEntry,
    action: string,
    actor: CanvasActor,
    compute: (
      base: CanvasElement[],
      files: Record<string, unknown>,
    ) => Promise<
      CanvasResult<{ outcome: ApplyOutcome; touched: string[]; changed?: string[]; value: T; summary: string }>
    >,
  ): Promise<CanvasResult<T>> {
    const logged = beginAction(entry, action, copy.main.canvas.canvasService.inProgress, actor)
    let attempts = 0
    for (;;) {
      const base = entry.elements
      const seq = entry.mutationSeq
      const computed = await compute(base, entry.files)
      if (!computed.ok) {
        finishAction(logged, 'failed', { summary: computed.error.code, error: computed.error.message })
        return computed
      }
      const atStake = new Set([
        ...computed.value.touched,
        ...(computed.value.changed ?? []),
        ...bumpedAgainstBase(base, computed.value.outcome.elements),
      ])
      const applied = await enqueue(entry, async (): Promise<CanvasResult<T> | 'retry'> => {
        if (!boards.has(entry.record.id)) return canvasFail('not_found', 'That board was deleted while this ran.')
        if (entry.mutationSeq !== seq && contested(entry, base, atStake)) return 'retry'
        const write = await applyAgentWrite(entry, computed.value.outcome, actor, computed.value.touched)
        if (!write.ok) return write
        return canvasOk(computed.value.value)
      })
      if (applied !== 'retry') {
        if (applied.ok) finishAction(logged, 'succeeded', { summary: computed.value.summary })
        else finishAction(logged, 'failed', { summary: applied.error.code, error: applied.error.message })
        return applied
      }
      attempts += 1
      if (attempts > 1) {
        const error = { code: 'interrupted' as const, message: copy.main.canvas.canvasService.thePersonEditedTheSame }
        finishAction(logged, 'interrupted', { summary: 'interrupted', error: error.message })
        return { ok: false, error }
      }
    }
  }

  /** Every write made while a scene font is missing says so: the label sizes it measured are off. */
  function withFontWarning(warnings: string[]): string[] {
    const report = deps.geometry.report()
    if (!report || report.missing.length === 0) return warnings
    if (!fontWarningLogged) {
      fontWarningLogged = true
      console.warn(`The Canvas hidden page is measuring text in a fallback font: ${report.missing.join(', ')}`)
    }
    return [...warnings, copy.main.canvas.canvasService.textWasMeasuredWithA(report.missing.join(', '))]
  }

  async function edit(
    id: string,
    request: CanvasEditRequest,
    actor: CanvasActor,
  ): Promise<CanvasResult<{ state: CanvasBoardState; result: CanvasEditResult }>> {
    const loaded = await load(id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    const errors = validateEditRequest(request, liveIds(entry.elements))
    if (errors.length > 0) return { ok: false, error: firstError(errors) }

    const applied = await runAgentMutation(entry, 'canvas_edit', actor, async (base) => {
      // No files go to the page: an edit only hands them back, and a board
      // with many images would pass the 16 MiB that a page call may carry.
      // The service merges the files that come back into the board's own.
      const response = await deps.geometry.call({ kind: 'apply-edit', elements: base, files: {}, edit: request })
      if (!response.ok) return response
      const result = response.value.result
      return canvasOk({
        outcome: { elements: response.value.elements, files: response.value.files },
        touched: [...result.updated, ...result.deleted],
        changed: response.value.changed,
        value: {
          created: result.created,
          updated: result.updated,
          deleted: result.deleted,
          tempIds: result.tempIds,
          warnings: withFontWarning(result.warnings),
        },
        summary: copy.main.canvas.canvasService.createdUpdatedDeleted(
          result.created.length,
          result.updated.length,
          result.deleted.length,
        ),
      })
    })
    if (!applied.ok) return applied
    return canvasOk({
      state: stateOf(entry),
      result: { ...applied.value, lint: lintScene(entry.elements) } satisfies CanvasEditResult,
    })
  }

  async function layout(
    id: string,
    request: CanvasLayoutRequest,
    actor: CanvasActor,
  ): Promise<CanvasResult<{ state: CanvasBoardState; warnings: string[] }>> {
    const loaded = await load(id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    if (!request || typeof request.op !== 'string' || !Array.isArray(request.elementIds)) {
      return canvasFail('invalid_edit', copy.main.canvas.canvasService.aLayoutNeedsAnOp)
    }
    const known = new Set(liveIds(entry.elements))
    const missing = request.elementIds.filter((element) => typeof element !== 'string' || !known.has(element))
    if (missing.length > 0) {
      return canvasFail('unknown_element', copy.main.canvas.canvasService.theseElementsAreNotOn(missing.join(', ')))
    }
    const applied = await runAgentMutation(entry, 'canvas_layout', actor, async (base) => {
      const response = await deps.geometry.call({ kind: 'layout', elements: base, request })
      if (!response.ok) return response
      return canvasOk({
        outcome: { elements: response.value.elements },
        touched: request.elementIds,
        changed: response.value.changed,
        value: withFontWarning(response.value.warnings ?? []),
        summary: copy.main.canvas.canvasService.overElementS(request.op, request.elementIds.length),
      })
    })
    if (!applied.ok) return applied
    return canvasOk({ state: stateOf(entry), warnings: applied.value })
  }

  async function importContent(
    id: string,
    request: CanvasImportRequest,
    actor: CanvasActor,
  ): Promise<CanvasResult<{ state: CanvasBoardState; result: CanvasEditResult }>> {
    const loaded = await load(id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    const mode = request?.mode === 'replace' ? 'replace' : 'merge'
    const hasMermaid = typeof request?.mermaid === 'string' && request.mermaid.trim().length > 0
    const hasScene = request?.scene !== undefined && request.scene !== null
    if (hasMermaid === hasScene) {
      return canvasFail('invalid_edit', copy.main.canvas.canvasService.anImportTakesEitherA)
    }

    const applied = await runAgentMutation(entry, 'canvas_import', actor, async (base) => {
      const response = hasMermaid
        ? await deps.geometry.call({ kind: 'import-mermaid', definition: request.mermaid as string })
        : await deps.geometry.call({ kind: 'import-scene', scene: request.scene })
      if (!response.ok) return response
      const incoming = response.value.elements
      const imported = incoming.map((element) => element.id)
      // `replace` tombstones what was there rather than dropping it: an open
      // editor holds those elements alive and would merge them straight back.
      const cleared =
        mode === 'replace'
          ? base
              .filter((element) => element.isDeleted !== true)
              .map((element) => ({
                ...element,
                isDeleted: true,
                version: (typeof element.version === 'number' ? element.version : 0) + 1,
                updated: deps.now(),
              }))
          : []
      return canvasOk({
        outcome: { elements: [...cleared, ...incoming], files: response.value.files },
        touched: cleared.map((element) => element.id),
        value: {
          created: imported,
          updated: [],
          deleted: cleared.map((element) => element.id),
          tempIds: {},
          warnings: withFontWarning([]),
        } satisfies CanvasEditResult,
        summary: copy.main.canvas.canvasService.importOfElementS(mode, imported.length),
      })
    })
    if (!applied.ok) return applied
    // A whole scene file brought onto an empty board keeps its background.
    if (hasScene && mode === 'replace') adoptBackground(entry, request.scene)
    return canvasOk({ state: stateOf(entry), result: { ...applied.value, lint: lintScene(entry.elements) } })
  }

  function adoptBackground(entry: BoardEntry, scene: unknown): void {
    const appState = typeof scene === 'object' && scene !== null ? (scene as { appState?: unknown }).appState : null
    if (typeof appState !== 'object' || appState === null) return
    entry.appState = { ...entry.appState, ...reduceAppState(appState as Record<string, unknown>) }
  }

  async function screenshot(
    id: string,
    opts: { elementIds?: string[]; maxEdge?: number; background?: boolean; dark?: boolean },
  ): Promise<CanvasResult<CanvasImage>> {
    const loaded = await load(id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    const wanted = Array.isArray(opts?.elementIds) && opts.elementIds.length > 0 ? new Set(opts.elementIds) : null
    const subject = entry.elements.filter(
      (element) => element.isDeleted !== true && (!wanted || wanted.has(element.id)),
    )
    if (subject.length === 0) {
      return canvasFail(
        'invalid_scene',
        wanted
          ? copy.main.canvas.canvasService.noneOfThoseElementsAre
          : copy.main.canvas.canvasService.theBoardIsEmptyThere,
      )
    }
    const requested =
      typeof opts?.maxEdge === 'number' && Number.isFinite(opts.maxEdge)
        ? Math.round(opts.maxEdge)
        : SCREENSHOT_DEFAULT_EDGE
    const maxEdge = Math.max(SCREENSHOT_MIN_EDGE, Math.min(requested, SCREENSHOT_MAX_EDGE))
    const base = {
      elements: entry.elements.filter((element) => element.isDeleted !== true),
      appState: entry.appState,
      files: entry.files,
      ...(wanted ? { elementIds: [...wanted] } : {}),
      background: opts?.background !== false,
      dark: opts?.dark === true,
    }

    const png = await deps.geometry.call({ kind: 'export-image', ...base, maxEdge, format: 'png' })
    if (!png.ok) return png
    if (png.value.image.data.length <= SCREENSHOT_PNG_BUDGET) return canvasOk(png.value.image)

    const jpeg = await deps.geometry.call({
      ...base,
      kind: 'export-image',
      maxEdge,
      format: 'jpeg',
      quality: SCREENSHOT_JPEG_QUALITY,
    })
    if (!jpeg.ok) return jpeg
    if (jpeg.value.image.data.length <= SCREENSHOT_JPEG_BUDGET) return canvasOk(jpeg.value.image)

    const smaller = await deps.geometry.call({
      ...base,
      kind: 'export-image',
      maxEdge: Math.max(SCREENSHOT_MIN_EDGE, Math.round(maxEdge * SCREENSHOT_RETRY_SCALE)),
      format: 'jpeg',
      quality: SCREENSHOT_JPEG_QUALITY,
    })
    if (!smaller.ok) return smaller
    if (smaller.value.image.data.length <= SCREENSHOT_JPEG_BUDGET) return canvasOk(smaller.value.image)
    return canvasFail('too_large', copy.main.canvas.canvasService.thisBoardDoesNotFit)
  }

  function changesSinceLastRead(id: string, readerKey: string): string[] {
    const entry = boards.get(id)
    if (!entry) return []
    const previous = entry.readSnapshots.get(readerKey)
    rememberRead(entry, readerKey, entry.elements)
    if (!previous) return []
    return summariseChanges(previous, entry.elements)
  }

  function rememberRead(entry: BoardEntry, key: string, elements: CanvasElement[]): void {
    entry.readSnapshots.delete(key)
    entry.readSnapshots.set(key, elements)
    while (entry.readSnapshots.size > READ_SNAPSHOT_LIMIT) {
      const oldest = entry.readSnapshots.keys().next()
      if (oldest.done) break
      entry.readSnapshots.delete(oldest.value)
    }
  }

  function actions(id: string): CanvasActionEntry[] {
    return boards.get(id)?.actions.slice() ?? []
  }

  // -------------------------------------------------------- the door's half

  /** Whether a door has shown a board lately: the one named, or any. */
  function shown(id?: string): boolean {
    const now = deps.now()
    const entries = id ? [boards.get(id)].filter((entry) => entry !== undefined) : [...boards.values()]
    return entries.some((entry) => [...entry.doors.values()].some((seen) => now - seen < DOOR_SEEN_MS))
  }

  /** Ask every open door to show a board. */
  function show(id: string): void {
    deps.emit('board.show', { id })
  }

  async function openBoard(id: string, door: string): Promise<CanvasResult<BoardScene>> {
    const loaded = await load(id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    if (door) entry.doors.set(door, deps.now())
    return canvasOk({
      board: summaryOf(entry.record),
      revision: entry.revision,
      elements: entry.elements,
      appState: entry.appState,
      files: entry.files,
    })
  }

  function closeBoard(id: string, door: string): void {
    boards.get(id)?.doors.delete(door)
  }

  async function changes(id: string, since: number, knownFiles: readonly string[]): Promise<CanvasResult<BoardChanges>> {
    const loaded = await load(id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    const elements =
      since < entry.baseline
        ? entry.elements
        : entry.elements.filter((element) => (entry.changedAt.get(element.id) ?? entry.baseline) > since)
    const known = new Set(knownFiles)
    const files: Record<string, unknown> = {}
    for (const element of elements) {
      const fileId = element.fileId
      if (typeof fileId === 'string' && !known.has(fileId) && entry.files[fileId] !== undefined) {
        files[fileId] = entry.files[fileId]
      }
    }
    return canvasOk({ revision: entry.revision, elements, files, appState: entry.appState })
  }

  async function commit(input: {
    id: string
    door: string
    baseRevision: number
    elements: CanvasElement[]
    appState: Record<string, unknown>
    files: Record<string, unknown>
  }): Promise<CanvasResult<BoardCommitReply>> {
    const loaded = await load(input.id)
    if (!loaded.ok) return loaded
    const entry = loaded.value
    if (input.door) entry.doors.set(input.door, deps.now())
    return enqueue(entry, async (): Promise<CanvasResult<BoardCommitReply>> => {
      if (!boards.has(entry.record.id)) return canvasFail('not_found', 'That board was deleted.')
      const before = entry.elements
      const beforeFiles = entry.files
      const beforeAppState = entry.appState
      entry.elements = repairBindingPairs(mergeElements(entry.elements, input.elements), deps.now(), freshNonce)
      entry.appState = { ...reduceAppState(input.appState) }
      entry.files = { ...entry.files, ...input.files }
      const written = await writeBoard(entry, before)
      if (!written.ok) {
        entry.elements = before
        entry.files = beforeFiles
        entry.appState = beforeAppState
        return written
      }
      recordHumanAction(entry, copy.main.canvas.canvasService.elementSOnTheBoard(liveCount(entry.elements)))
      deps.emit('board.changed', { id: entry.record.id, revision: entry.revision, door: input.door })
      // What the door does not hold as the board does: everything that changed
      // after the revision it cited, except what it sent and the merge kept.
      const sent = new Map(input.elements.map((element) => [element.id, element]))
      const behind = input.baseRevision < entry.baseline
      const missing = entry.elements.filter((element) => {
        if (sameVersion(sent.get(element.id), element)) return false
        return behind || (entry.changedAt.get(element.id) ?? entry.baseline) > input.baseRevision
      })
      return canvasOk({ revision: entry.revision, elements: missing.length > 0 ? missing : null })
    })
  }

  /** The person is drawing: other doors stop showing an agent holding the pen. */
  function touch(id: string, door: string): void {
    const entry = boards.get(id)
    if (!entry) return
    if (door) entry.doors.set(door, deps.now())
    claim(entry, { controller: 'human' })
  }

  return {
    listBoards,
    resolveBoard,
    createBoard,
    renameBoard,
    deleteBoard,
    readBoard,
    edit,
    layout,
    importContent,
    screenshot,
    changesSinceLastRead,
    actions,
    shown,
    show,
    openBoard,
    closeBoard,
    changes,
    commit,
    touch,
  }
}
