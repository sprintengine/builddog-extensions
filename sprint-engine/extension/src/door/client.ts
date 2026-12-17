// The door's calls to its worker, within the frame's limits.
//
// A frame sends at most 120 messages in any ten seconds, and a message over
// the limit is refused rather than queued. So the door keeps its own count and
// waits for room before it sends, leaving a margin for BuildDog's own calls
// (the theme, the sidebar, the events).

import type { ExtensionMountContext } from '@builddog/extension-sdk'

import type { SprintMethods } from '../contract'

/** The sends that the door allows itself in any {@link WINDOW_MS}. The frame's limit is 120. */
export const DOOR_SENDS_PER_WINDOW = 100
const WINDOW_MS = 10_000
/** How many times a read is tried again after a refusal that says to try again. */
const RETRIES = 3
const RETRYABLE = new Set(['rate_limited', 'unavailable', 'timeout'])

export type DoorAnswer<T> = { ok: true; value: T } | { ok: false; code: string; message: string }

type ReadMethod = { [M in keyof SprintMethods]: SprintMethods[M]['access'] extends 'read' ? M : never }[keyof SprintMethods]
type OperateMethod = Exclude<keyof SprintMethods, ReadMethod>
type Params<M extends keyof SprintMethods> = SprintMethods[M]['params']
type Result<M extends keyof SprintMethods> = SprintMethods[M]['result']

export type DoorClient = {
  read<M extends ReadMethod>(method: M, params: Params<M>): Promise<DoorAnswer<Result<M>>>
  operate<M extends OperateMethod>(method: M, params: Params<M>): Promise<DoorAnswer<Result<M>>>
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

export function createDoorClient(studio: Pick<ExtensionMountContext, 'methods'>, options: DoorClientOptions = {}): DoorClient {
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const randomId = options.randomId ?? randomHex
  const methods = studio.methods<SprintMethods>()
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

  async function call<T>(kind: 'read' | 'operate', method: keyof SprintMethods, params: unknown): Promise<DoorAnswer<T>> {
    // One command id for every try, so that the worker answers a retry of a
    // change that did land with that change's answer rather than making it twice.
    const commandId = kind === 'operate' ? randomId() : undefined
    for (let attempt = 0; ; attempt++) {
      await room()
      const answer =
        kind === 'read'
          ? await methods.read(method as ReadMethod, params as never)
          : await methods.operate(method as OperateMethod, params as never, { commandId })
      if (answer.ok) return { ok: true, value: answer.result as T }
      if (!RETRYABLE.has(answer.code) || attempt >= RETRIES) return { ok: false, code: answer.code, message: answer.message }
      await sleep(1_000 * (attempt + 1))
    }
  }

  return {
    read: (method, params) => call('read', method, params),
    operate: (method, params) => call('operate', method, params),
  }
}
