// The door's calls to its worker, within the frame's limits.
//
// A frame sends at most 120 messages in any ten seconds, and a message over
// the limit is refused rather than queued. So the door keeps its own count and
// waits for room before it sends, leaving a margin for BuildDog's own calls
// (the theme, the sidebar, the events). A value too large for one message goes
// in pieces through `transfer.put` and comes back in pieces through
// `transfer.get` (see shared/transfer.ts).

import type { ExtensionMountContext } from '@builddog/extension-sdk'

import type { CanvasMethods } from '../shared/contract'
import { fitsInline, fromPieces, type Transferred, type TransferTicket, toPieces } from '../shared/transfer'

/** The sends that the door allows itself in any {@link WINDOW_MS}. The frame's limit is 120. */
export const DOOR_SENDS_PER_WINDOW = 100
const WINDOW_MS = 10_000
/** How many times a call is tried again after a refusal that says to try again. */
const RETRIES = 4
/** The refusals after which a read is tried again. */
const READ_RETRYABLE = new Set(['rate_limited', 'unavailable', 'timeout'])
/**
 * The refusals after which an operate is tried again: only the frame's own
 * refusal, which never reached the worker. A call that timed out or found the
 * worker unavailable may have run, and the host does not keep the command id
 * that would let the worker answer a second try with the first answer, so
 * trying it again could make a second board.
 */
const OPERATE_RETRYABLE = new Set(['rate_limited'])

export type DoorAnswer<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

type ReadMethod = { [M in keyof CanvasMethods]: CanvasMethods[M]['access'] extends 'read' ? M : never }[keyof CanvasMethods]
type OperateMethod = Exclude<keyof CanvasMethods, ReadMethod>
type Params<M extends keyof CanvasMethods> = CanvasMethods[M]['params']
type Result<M extends keyof CanvasMethods> = CanvasMethods[M]['result']

export type DoorClient = {
  read<M extends ReadMethod>(method: M, params: Params<M>): Promise<DoorAnswer<Result<M>>>
  operate<M extends OperateMethod>(method: M, params: Params<M>): Promise<DoorAnswer<Result<M>>>
  /** The value that an answer carries, fetching its pieces when it came as a ticket. */
  receive<T>(answer: Transferred<T>): Promise<DoorAnswer<T>>
  /** A value as the worker can take it: itself, or a ticket for the pieces that were sent ahead. */
  send<T>(value: T): Promise<DoorAnswer<T | TransferTicket>>
}

export type DoorClientOptions = {
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  randomId?: () => string
}

function randomHex(): string {
  const bytes = new Uint8Array(9)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function createDoorClient(studio: Pick<ExtensionMountContext, 'methods'>, options: DoorClientOptions = {}) {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const randomId = options.randomId ?? randomHex
  const methods = studio.methods<CanvasMethods>()
  const sent: number[] = []

  async function room(): Promise<void> {
    for (;;) {
      const at = now()
      while (sent.length > 0 && (sent[0] as number) <= at - WINDOW_MS) sent.shift()
      if (sent.length < DOOR_SENDS_PER_WINDOW) {
        sent.push(at)
        return
      }
      await sleep((sent[0] as number) + WINDOW_MS - at + 5)
    }
  }

  async function call<T>(
    kind: 'read' | 'operate',
    method: keyof CanvasMethods,
    params: unknown,
  ): Promise<DoorAnswer<T>> {
    // One command id for every try, which a host that keeps it can use to
    // answer a second try with the first answer.
    const commandId = kind === 'operate' ? randomId() : undefined
    const retryable = kind === 'read' ? READ_RETRYABLE : OPERATE_RETRYABLE
    for (let attempt = 0; ; attempt++) {
      await room()
      const answer =
        kind === 'read'
          ? await methods.read(method as ReadMethod, params as never)
          : await methods.operate(method as OperateMethod, params as never, { commandId })
      if (answer.ok) return { ok: true, value: answer.result as T }
      if (!retryable.has(answer.code) || attempt >= RETRIES) {
        return { ok: false, code: answer.code, message: answer.message }
      }
      await sleep(1_000 * (attempt + 1))
    }
  }

  const client: DoorClient = {
    read: (method, params) => call('read', method, params),
    operate: (method, params) => call('operate', method, params),
    async receive<T>(answer: Transferred<T>): Promise<DoorAnswer<T>> {
      if ('inline' in answer) return { ok: true, value: answer.inline }
      const pieces: string[] = []
      for (let index = 0; index < answer.pieces; index++) {
        const piece = await client.read('transfer.get', { transfer: answer.transfer, index })
        if (!piece.ok) return piece
        pieces.push(piece.value.data)
      }
      try {
        return { ok: true, value: fromPieces(pieces) as T }
      } catch {
        return { ok: false, code: 'missing', message: 'The pieces of that board did not make a board.' }
      }
    },
    async send<T>(value: T): Promise<DoorAnswer<T | TransferTicket>> {
      if (fitsInline(value)) return { ok: true, value }
      const pieces = toPieces(value)
      const transfer = randomId()
      for (let index = 0; index < pieces.length; index++) {
        const put = await client.operate('transfer.put', {
          transfer,
          index,
          pieces: pieces.length,
          data: pieces[index] as string,
        })
        if (!put.ok) return put
      }
      return { ok: true, value: { transfer, pieces: pieces.length } }
    },
  }
  return client
}
