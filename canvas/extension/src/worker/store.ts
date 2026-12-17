// Where the boards are kept: one `.excalidraw` file for each board in the
// worker's data folder, and a small index of each board's id, name, revision
// and when it last changed. Boards belong to the machine, not to a project, so
// there is one folder for all of them.
//
// The files are in the data folder rather than in the extension's storage
// because a board with pasted images easily passes the storage's 1 MB limit
// for one value. Every write goes to a temporary file first and is renamed
// over the old one, so that a board is never left half written.

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { isRecord } from '../shared/records'
import { emptyScene, parseSceneFile, serializeSceneFile } from '../shared/scene-file'
import type { CanvasResult, CanvasSceneFile } from '../shared/types'
import { canvasFail, canvasOk } from '../shared/types'

/** One board in the index. */
export type BoardRecord = {
  id: string
  name: string
  /** Epoch milliseconds. */
  modifiedAt: number
  /** The revision of the last write, so that a door's revision still means something after the worker restarts. */
  revision: number
  elementCount: number
}

export type BoardStore = {
  /** Every board, in no particular order. */
  list(): Promise<BoardRecord[]>
  get(id: string): Promise<BoardRecord | null>
  /** Add a board to the index and write its empty file. */
  create(name: string, now: number): Promise<BoardRecord>
  /** Change a board's entry in the index. */
  update(id: string, change: Partial<Omit<BoardRecord, 'id'>>): Promise<BoardRecord | null>
  /** Remove a board and its file. */
  remove(id: string): Promise<boolean>
  readScene(id: string): Promise<CanvasResult<CanvasSceneFile>>
  writeScene(id: string, scene: CanvasSceneFile): Promise<CanvasResult<void>>
}

const INDEX_FILE = 'boards.json'
const BOARDS_FOLDER = 'boards'

/** A new board id: short, and safe as a file name everywhere. */
export function newBoardId(): string {
  return `b${randomBytes(6).toString('hex')}`
}

/** Whether a string is shaped like a board id, so that it can never name a path. */
export function isBoardId(value: unknown): value is string {
  return typeof value === 'string' && /^b[0-9a-f]{12}$/u.test(value)
}

function recordOf(value: unknown): BoardRecord | null {
  if (!isRecord(value) || !isBoardId(value.id) || typeof value.name !== 'string') return null
  const number = (field: unknown): number => (typeof field === 'number' && Number.isFinite(field) ? field : 0)
  return {
    id: value.id,
    name: value.name,
    modifiedAt: number(value.modifiedAt),
    revision: number(value.revision),
    elementCount: number(value.elementCount),
  }
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${randomBytes(6).toString('hex')}.tmp`
  try {
    await writeFile(temp, text)
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createBoardStore(dataDir: string): BoardStore {
  const indexPath = join(dataDir, INDEX_FILE)
  const boardsDir = join(dataDir, BOARDS_FOLDER)
  const filePath = (id: string): string => join(boardsDir, `${id}.excalidraw`)
  let index: Map<string, BoardRecord> | null = null
  // Every change to the index runs after the one before it.
  let queue: Promise<unknown> = Promise.resolve()

  async function load(): Promise<Map<string, BoardRecord>> {
    if (index) return index
    const loaded = new Map<string, BoardRecord>()
    try {
      const parsed: unknown = JSON.parse(await readFile(indexPath, 'utf8'))
      const boards = isRecord(parsed) && Array.isArray(parsed.boards) ? parsed.boards : []
      for (const entry of boards) {
        const record = recordOf(entry)
        if (record) loaded.set(record.id, record)
      }
    } catch {
      // No index yet, or one that cannot be read: start with no boards. The
      // board files are left where they are.
    }
    index ??= loaded
    return index
  }

  function serial<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task)
    queue = next.catch(() => undefined)
    return next
  }

  async function saveIndex(boards: Map<string, BoardRecord>): Promise<void> {
    await mkdir(dataDir, { recursive: true })
    await writeAtomic(indexPath, `${JSON.stringify({ boards: [...boards.values()] }, null, 2)}\n`)
  }

  return {
    async list() {
      return [...(await load()).values()].map((record) => ({ ...record }))
    },
    async get(id) {
      const record = (await load()).get(id)
      return record ? { ...record } : null
    },
    create(name, now) {
      return serial(async () => {
        const boards = await load()
        const record: BoardRecord = { id: newBoardId(), name, modifiedAt: now, revision: 0, elementCount: 0 }
        await mkdir(boardsDir, { recursive: true })
        await writeAtomic(filePath(record.id), serializeSceneFile(emptyScene()))
        boards.set(record.id, record)
        await saveIndex(boards)
        return { ...record }
      })
    },
    update(id, change) {
      return serial(async () => {
        const boards = await load()
        const record = boards.get(id)
        if (!record) return null
        Object.assign(record, change, { id })
        await saveIndex(boards)
        return { ...record }
      })
    },
    remove(id) {
      return serial(async () => {
        const boards = await load()
        if (!boards.delete(id)) return false
        await saveIndex(boards)
        await rm(filePath(id), { force: true })
        return true
      })
    },
    async readScene(id) {
      if (!isBoardId(id)) return canvasFail('not_found', `There is no board ${id}.`)
      let text: string
      try {
        text = await readFile(filePath(id), 'utf8')
      } catch (error) {
        if ((error as { code?: unknown }).code === 'ENOENT') return canvasOk(emptyScene())
        return canvasFail('forbidden', `The board file could not be read: ${message(error)}`)
      }
      return parseSceneFile(text)
    },
    async writeScene(id, scene) {
      if (!isBoardId(id)) return canvasFail('not_found', `There is no board ${id}.`)
      try {
        await mkdir(boardsDir, { recursive: true })
        await writeAtomic(filePath(id), serializeSceneFile(scene))
        return canvasOk(undefined)
      } catch (error) {
        return canvasFail('forbidden', `The board could not be written: ${message(error)}`)
      }
    },
  }
}
