// Holding a large value's pieces in the worker: the pieces of what it sends
// the door, and of what the door sends it. Pieces wait for a while and are
// then let go, so that a transfer abandoned halfway does not stay in memory.
// (The hidden page needs none of this: a call to it may carry 16 MiB.)

import { fitsInline, fromPieces, TRANSFER_PIECE_CHARS, type Transferred, toPieces } from './transfer'

/** How long pieces wait to be fetched, or for the rest of them to arrive. */
export const PIECES_TTL_MS = 2 * 60 * 1000
/** The most pieces that one value may have: 40 MB of base64. */
export const PIECES_MAX = 1_000

export type PiecePut = { transfer: string; index: number; pieces: number; data: string }

type Held = { pieces: Array<string | undefined>; expires: number }

function randomTransferId(): string {
  const bytes = new Uint8Array(9)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Whether a value is a well-formed piece: its transfer, its place, how many there are, and its data. */
export function isPiecePut(value: unknown): value is PiecePut {
  if (typeof value !== 'object' || value === null) return false
  const put = value as Record<string, unknown>
  return (
    typeof put.transfer === 'string' &&
    /^[0-9a-z-]{8,64}$/u.test(put.transfer) &&
    Number.isInteger(put.index) &&
    Number.isInteger(put.pieces) &&
    (put.pieces as number) > 0 &&
    (put.pieces as number) <= PIECES_MAX &&
    (put.index as number) >= 0 &&
    (put.index as number) < (put.pieces as number) &&
    typeof put.data === 'string' &&
    put.data.length <= TRANSFER_PIECE_CHARS
  )
}

export type PieceStore = {
  /** A value to send: in the message itself, or held as pieces for the other side to fetch. */
  send<T>(value: T): Transferred<T>
  /** One piece of a held value. The last piece fetched lets the value go. */
  get(transfer: string, index: number): string | undefined
  /** One piece of a value that the other side is sending. Answers how many have arrived, or null when the count changed. */
  put(piece: PiecePut): number | null
  /** The value that the other side sent in pieces, once they have all arrived. */
  take(transfer: string): { ok: true; value: unknown } | { ok: false; message: string }
}

export function createPieceStore(options: { now?: () => number; randomId?: () => string } = {}): PieceStore {
  const now = options.now ?? Date.now
  const randomId = options.randomId ?? randomTransferId
  const held = new Map<string, Held>()

  function sweep(): void {
    const at = now()
    for (const [id, entry] of held) if (entry.expires < at) held.delete(id)
  }

  return {
    send(value) {
      if (fitsInline(value)) return { inline: value }
      sweep()
      const pieces = toPieces(value)
      const transfer = randomId()
      held.set(transfer, { pieces, expires: now() + PIECES_TTL_MS })
      return { transfer, pieces: pieces.length }
    },
    get(transfer, index) {
      const entry = held.get(transfer)
      const data = entry?.pieces[index]
      if (!entry || data === undefined) return undefined
      entry.expires = now() + PIECES_TTL_MS
      if (index === entry.pieces.length - 1) held.delete(transfer)
      return data
    },
    put({ transfer, index, pieces, data }) {
      sweep()
      const entry = held.get(transfer) ?? { pieces: new Array<string | undefined>(pieces), expires: 0 }
      if (entry.pieces.length !== pieces) return null
      entry.pieces[index] = data
      entry.expires = now() + PIECES_TTL_MS
      held.set(transfer, entry)
      return entry.pieces.filter((piece) => piece !== undefined).length
    },
    take(transfer) {
      const entry = held.get(transfer)
      held.delete(transfer)
      if (!entry || entry.pieces.some((piece) => piece === undefined)) {
        return { ok: false, message: 'Not every piece of that value arrived. Send it again.' }
      }
      try {
        return { ok: true, value: fromPieces(entry.pieces as string[]) }
      } catch {
        return { ok: false, message: 'The pieces that arrived do not make a value.' }
      }
    },
  }
}
