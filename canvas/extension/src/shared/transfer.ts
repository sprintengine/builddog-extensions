// Moving a large value between the door and the worker.
//
// A frame sends at most 120 messages in any ten seconds, each of at most
// 64 KiB, and a board with pasted images is easily several megabytes. So a
// value that does not fit one message travels as numbered pieces: the JSON
// text, as UTF-8 in base64, cut into pieces that fit a message with room to
// spare. Base64 is used rather than the JSON text itself because its length
// does not change when it is put inside another JSON message, so a piece's
// size is known before it is sent.

/** The most base64 characters in one piece. A message of one piece stays well under 64 KiB. */
export const TRANSFER_PIECE_CHARS = 40_000

/** A value whose JSON is at most this long travels in the message itself. */
export const TRANSFER_INLINE_BYTES = 40_000

/** A value too large for one message, waiting to be fetched in pieces. */
export type TransferTicket = { transfer: string; pieces: number }

/** A value as a method answers it: in the message, or as a ticket for its pieces. */
export type Transferred<T> = { inline: T } | TransferTicket

export function isTransferTicket(value: unknown): value is TransferTicket {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as TransferTicket).transfer === 'string' &&
    typeof (value as TransferTicket).pieces === 'number'
  )
}

/** The UTF-8 length of a string, without allocating its bytes. */
export function utf8Length(text: string): number {
  let length = 0
  for (let at = 0; at < text.length; at++) {
    const code = text.charCodeAt(at)
    if (code < 0x80) length += 1
    else if (code < 0x800) length += 2
    else if (code >= 0xd800 && code <= 0xdbff) {
      length += 4
      at++
    } else length += 3
  }
  return length
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  const step = 0x8000
  for (let at = 0; at < bytes.length; at += step) {
    binary += String.fromCharCode(...bytes.subarray(at, at + step))
  }
  return btoa(binary)
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

/** A value's JSON as pieces of base64. */
export function toPieces(value: unknown): string[] {
  const encoded = toBase64(new TextEncoder().encode(JSON.stringify(value)))
  const pieces: string[] = []
  for (let at = 0; at < encoded.length; at += TRANSFER_PIECE_CHARS) {
    pieces.push(encoded.slice(at, at + TRANSFER_PIECE_CHARS))
  }
  return pieces.length > 0 ? pieces : ['']
}

/** The value that a list of pieces carries. Throws when the pieces do not make JSON. */
export function fromPieces(pieces: readonly string[]): unknown {
  const text = new TextDecoder().decode(fromBase64(pieces.join('')))
  return JSON.parse(text)
}

/** Whether a value fits in one message as it is. */
export function fitsInline(value: unknown): boolean {
  return utf8Length(JSON.stringify(value) ?? '') <= TRANSFER_INLINE_BYTES
}
