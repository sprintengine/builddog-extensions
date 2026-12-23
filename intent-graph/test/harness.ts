// The worker against the SDK's fake host, with short waits, and items of a chat
// made with as little as a test needs to say.

import type { ActivityCall, ActivityLane, ActivityMessage, ActivityStep, ActivityStepItems, ActivityTurn } from '@builddog/extension-sdk'
import { createFakeMainHost, type FakeMainHostOptions, openSurface } from '@builddog/extension-sdk/testing'

import { createWorker, type WorkerOptions } from '../extension/src/main'
import { type ChatModel, PANEL_ID } from '../extension/src/panel'
import { manifest } from './manifest'

export const T0 = Date.UTC(2026, 11, 7, 9, 0)
export const at = (seconds: number): number => T0 + seconds * 1_000
export const REF = { workspaceId: 'ws-app', agentId: 'chat-1' }

export const items = (some: Partial<ActivityStepItems>): ActivityStepItems => ({ turns: [], messages: [], steps: [], lanes: [], ...some })

export const call = (id: string, more: Partial<ActivityCall> = {}): ActivityCall => ({
  id,
  name: 'Read',
  kind: 'file_read',
  summary: 'Read app.ts',
  status: 'ok',
  failed: false,
  files: [],
  ...more,
})

export const step = (id: string, more: Partial<ActivityStep> = {}): ActivityStep => ({
  id,
  turnId: 't1',
  laneId: null,
  summary: 'Read app.ts',
  calls: [call(id)],
  failed: 0,
  state: 'done',
  ...more,
})

export const lane = (id: string, more: Partial<ActivityLane> = {}): ActivityLane => ({
  id,
  parentId: null,
  stepId: null,
  turnId: 't1',
  state: 'completed',
  ...more,
})

export const turn = (id: string, more: Partial<ActivityTurn> = {}): ActivityTurn => ({ id, state: 'completed', ...more })

export const message = (id: string, text: string, more: Partial<ActivityMessage> = {}): ActivityMessage => ({
  id,
  turnId: 't1',
  laneId: null,
  text,
  ...more,
})

/** A chat of `count` turns, each a message, a step and a reply. */
export function turns(count: number, words = 'I look at part'): ActivityStepItems {
  const each = Array.from({ length: count }, (_, index) => index + 1)
  return {
    turns: each.map((n) => turn(`t${n}`, { startedAt: at(n * 10), endedAt: at(n * 10 + 8), reply: `Part ${n} is fine.` })),
    messages: each.map((n) => message(`m${n}`, `Check part ${n}`, { turnId: `t${n}`, at: at(n * 10) })),
    steps: each.map((n) => step(`c${n}`, { turnId: `t${n}`, said: `${words} ${n}.`, startedAt: at(n * 10 + 2), endedAt: at(n * 10 + 4) })),
    lanes: [],
  }
}

export type SetupOptions = Pick<FakeMainHostOptions, 'capabilities' | 'appState' | 'storage' | 'services'> & {
  chat?: Partial<ActivityStepItems> | null
  worker?: WorkerOptions
  /** Runs before each answer about a call, so that a test can hold one back. */
  beforeDetail?: () => Promise<void> | void
}

export async function until<T>(read: () => T | null | undefined | false, what = 'what the test waits for'): Promise<T> {
  const start = Date.now()
  for (;;) {
    const found = read()
    if (found) return found
    if (Date.now() - start > 4_000) throw new Error(`Waited too long for ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

export async function setup({ chat = {}, worker, beforeDetail, ...host }: SetupOptions = {}) {
  const fake = createFakeMainHost({ manifest, ...host })
  const { activity } = fake.services
  if (chat) {
    activity.addChat({ ...REF, title: 'Drafts vanish', updatedAt: at(100) })
    activity.setSteps(REF, chat)
  }
  const requireService: typeof fake.host.requireService = (token) => {
    const service = fake.host.requireService(token) as { stepDetail?: (...given: unknown[]) => unknown }
    const { stepDetail } = service
    if (!beforeDetail || !stepDetail) return service as never
    return { ...service, stepDetail: async (...given: unknown[]) => (await beforeDetail(), stepDetail(...given)) } as never
  }
  const graph = createWorker({ ...fake.host, requireService }, { lingerMs: 60, drawMs: 5, gatherMs: 20, log: () => {}, ...worker })
  const open = async (more: Partial<Parameters<typeof openSurface>[1]> = {}) => {
    const view = await openSurface(fake, { panelId: PANEL_ID, ...more })
    return Object.assign(view, {
      chats: () => (view.read('/chats') ?? []) as unknown as ChatModel[],
      shown: () => ((view.read('/chats') ?? []) as unknown as ChatModel[]).find((each) => each.id === view.read('/view/chat')),
      timeline: () => view.find({ type: 'Timeline' }),
    })
  }
  /** Opens the panel and waits for its timeline. */
  const drawn = async (more: Partial<Parameters<typeof openSurface>[1]> = {}) => {
    const view = await open(more)
    await until(() => view.shown()?.drawn, 'the timeline')
    return view
  }
  return { fake, activity, graph, open, drawn, close: () => graph?.close() }
}
