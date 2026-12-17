// The methods that the door calls. A board can be far larger than one frame
// message, so a scene goes out, and a commit comes in, in pieces: the
// `transfer.*` methods hold the pieces, and the other methods answer a ticket
// for them instead of the value when it does not fit (see shared/transfer.ts).

import type { ModuleMethodParsed, ModuleMethodRegistrations } from '@builddog/extension-sdk'

import { canvasCommitOf } from '../shared/commit-checks'
import type { BoardCommit, CanvasMethods } from '../shared/contract'
import { createPieceStore, isPiecePut } from '../shared/pieces'
import { isRecord } from '../shared/records'
import { isTransferTicket } from '../shared/transfer'
import type { CanvasResult } from '../shared/types'
import type { CanvasService } from './service'

/** What a handler answers: its result, or a refusal in a code and a sentence. */
type Answer<R> = { ok: true; result: R } | { ok: false; code: string; message: string }

function fail(code: string, message: string): { ok: false; code: string; message: string } {
  return { ok: false, code, message }
}

function answerOf<T, R>(result: CanvasResult<T>, shape: (value: T) => R): Answer<R> {
  return result.ok ? { ok: true, result: shape(result.value) } : fail(result.error.code, result.error.message)
}

const parse = {
  none: (): ModuleMethodParsed<Record<string, never>> => ({ ok: true, params: {} }),
  id(value: unknown): ModuleMethodParsed<{ id: string }> {
    return isRecord(value) && typeof value.id === 'string' && value.id
      ? { ok: true, params: { id: value.id } }
      : { ok: false, message: 'Name a board by its id.' }
  },
  door(value: unknown): ModuleMethodParsed<{ id: string; door: string }> {
    return isRecord(value) && typeof value.id === 'string' && value.id && typeof value.door === 'string'
      ? { ok: true, params: { id: value.id, door: value.door } }
      : { ok: false, message: 'Name a board by its id, and the door that asks.' }
  },
}

export function createDoorMethods(service: CanvasService, now: () => number): ModuleMethodRegistrations<CanvasMethods> {
  const pieces = createPieceStore({ now })
  const send = pieces.send

  return {
    'boards.list': {
      access: 'read',
      params: parse.none,
      handler: async () => ({ ok: true, result: { boards: await service.listBoards() } }),
    },
    'boards.create': {
      access: 'operate',
      params: (value) =>
        isRecord(value) && (value.name === undefined || typeof value.name === 'string')
          ? { ok: true, params: value.name === undefined ? {} : { name: value.name as string } }
          : { ok: false, message: 'A new board takes at most a name.' },
      handler: async ({ name }) => answerOf(await service.createBoard(name), (board) => ({ board })),
    },
    'boards.rename': {
      access: 'operate',
      params: (value) =>
        isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
          ? { ok: true, params: { id: value.id, name: value.name } }
          : { ok: false, message: 'Name a board by its id, and give its new name.' },
      handler: async ({ id, name }) => answerOf(await service.renameBoard(id, name), (board) => ({ board })),
    },
    'boards.delete': {
      access: 'operate',
      params: parse.id,
      handler: async ({ id }) => answerOf(await service.deleteBoard(id), () => ({ deleted: true as const })),
    },
    'board.open': {
      access: 'read',
      params: parse.door,
      handler: async ({ id, door }) => answerOf(await service.openBoard(id, door), (scene) => send(scene)),
    },
    'board.changes': {
      access: 'read',
      params: (value) =>
        isRecord(value) &&
        typeof value.id === 'string' &&
        typeof value.since === 'number' &&
        Array.isArray(value.knownFiles) &&
        value.knownFiles.every((file) => typeof file === 'string')
          ? { ok: true, params: { id: value.id, since: value.since, knownFiles: value.knownFiles as string[] } }
          : { ok: false, message: 'Name a board, the revision the door holds and the files it has.' },
      handler: async ({ id, since, knownFiles }) =>
        answerOf(await service.changes(id, since, knownFiles), (changes) => send(changes)),
    },
    'board.commit': {
      access: 'operate',
      params: (value) =>
        isTransferTicket(value) || isRecord(value)
          ? { ok: true, params: value as BoardCommit }
          : { ok: false, message: 'A commit names a board and carries its elements.' },
      handler: async (params) => {
        let input: unknown = params
        if (isTransferTicket(params)) {
          const assembled = pieces.take(params.transfer)
          if (!assembled.ok) return fail('missing', assembled.message)
          input = assembled.value
        }
        const checked = canvasCommitOf(input)
        if (!checked.ok) return fail(checked.error.code, checked.error.message)
        return answerOf(await service.commit(checked.value), (reply) => send(reply))
      },
    },
    'board.close': {
      access: 'read',
      params: parse.door,
      handler: ({ id, door }) => {
        service.closeBoard(id, door)
        return { ok: true, result: { closed: true as const } }
      },
    },
    'board.touch': {
      access: 'read',
      params: parse.door,
      handler: ({ id, door }) => {
        service.touch(id, door)
        return { ok: true, result: { noted: true as const } }
      },
    },
    'transfer.put': {
      access: 'operate',
      params: (value) =>
        isPiecePut(value)
          ? { ok: true, params: value }
          : { ok: false, message: 'A piece names its transfer, its place, how many there are, and carries its data.' },
      handler: (piece) => {
        const received = pieces.put(piece)
        return received === null
          ? fail('invalid_params', 'The piece count changed.')
          : { ok: true, result: { received } }
      },
    },
    'transfer.get': {
      access: 'read',
      params: (value) =>
        isRecord(value) && typeof value.transfer === 'string' && Number.isInteger(value.index)
          ? { ok: true, params: { transfer: value.transfer, index: value.index as number } }
          : { ok: false, message: 'Name the transfer and the piece.' },
      handler: ({ transfer, index }) => {
        const data = pieces.get(transfer, index)
        return data === undefined
          ? fail('missing', 'That piece is gone. Ask for the board again.')
          : { ok: true, result: { data } }
      },
    },
  }
}
