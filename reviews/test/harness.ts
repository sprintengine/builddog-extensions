// One worker against the SDK's fake host, with a project, a worktree of it
// where an agent works on a branch, and helpers that act as reviewers.

import { AsyncLocalStorage } from 'node:async_hooks'

import { EXTENSION_HOST_SERVICES, type MainHost, type McpConnectionMetadata, type McpToolResult } from '@builddog/extension-sdk'
import type { SurfaceInvoker, SurfacePanelServer } from '@builddog/extension-sdk/surfaces'
import { createFakeMainHost, type OpenedSurface } from '@builddog/extension-sdk/testing'

import { createWorker } from '../extension/src/main'
import type { Finding, Review } from '../extension/src/model'
import { manifest } from './manifest'

export const ROOT = '/Users/dev/projects/app'
export const TREE = `${ROOT}-worktrees/login-form`
/** A second project on the same server. */
export const SITE = '/Users/dev/projects/site'

/**
 * BuildDog ends a call when it answers, and refuses what work set going by
 * that call asks of it afterwards. The fake host does not, so the harness
 * does: the worker starts as its own work; each tool call, each panel's
 * load and action, and each delivery to a listener that a call handed over
 * is a call of its own; and BuildDog, called for a call that has ended,
 * rejects. Each call runs as whoever set it off, and a host method that the
 * caller may not use is refused as BuildDog's table of requirements says
 * (EXTENSION_HOST_SERVICES). The worker's own work, and an agent's tool
 * call, run as the person at the machine.
 */
const OWN = 'own work'
const PERSON: SurfaceInvoker = { clientId: 'owner', grants: [] }

/** Whether an invoker holds what a host method needs of whoever set the call off. */
const holds = (invoker: SurfaceInvoker, need: string | null): boolean =>
  need === null || invoker.clientId === 'owner' || (need !== 'owner' && (invoker.grants as readonly string[]).includes(need))

type Requirement = { invoker: string | null; refusal: 'answer' | 'reject' | 'throw' }
const requirementOf = (serviceKey: string | undefined, method: string): Requirement | undefined => {
  const service = EXTENSION_HOST_SERVICES.find((each) => each.key === serviceKey) as { methods?: Record<string, Requirement> } | undefined
  return service?.methods?.[method]
}

function gated(host: MainHost) {
  const calls = new AsyncLocalStorage<string>()
  const ended = new Set<string>()
  const invokers = new Map<string, SurfaceInvoker>()
  const invoker = (): SurfaceInvoker => invokers.get(calls.getStore() ?? OWN) ?? PERSON
  let made = 0
  /** Stand-ins for host methods by name, which a test sets to hold or change what BuildDog answers. */
  const held = new Map<string, (real: (...args: unknown[]) => unknown, ...args: unknown[]) => unknown>()
  /** Who set off each call of a host method that BuildDog let through, by the method's name, in order. */
  const callers: Array<{ method: string; by: string }> = []
  const refuse = () => {
    const id = calls.getStore()
    if (id !== undefined && ended.has(id)) throw new Error('The extension called BuildDog for a call that has already ended, so BuildDog refused it.')
  }
  const call = <T>(work: () => T, as: SurfaceInvoker = PERSON): T => {
    const id = `call ${++made}`
    invokers.set(id, as)
    let answer: T
    try {
      answer = calls.run(id, work)
    } catch (error) {
      ended.add(id)
      throw error
    }
    if (answer instanceof Promise) void answer.finally(() => ended.add(id)).catch(() => undefined)
    else ended.add(id)
    return answer
  }
  // A listener that the extension handed over is delivered as its own work when its own work handed it
  // over, and otherwise as a call of its own, which ends when the listener returns.
  const delivered = (arg: unknown): unknown => {
    if (typeof arg !== 'function') return arg
    const own = calls.getStore() === OWN
    const registrant = invoker()
    return (...args: unknown[]) => (own ? calls.run(OWN, () => arg(...args)) : call(() => arg(...args), registrant))
  }
  const gate = <T>(service: T, serviceKey?: string): T =>
    service && typeof service === 'object'
      ? new Proxy(service as object, {
          get(target, key) {
            const value = Reflect.get(target, key)
            if (typeof value !== 'function') return value
            return (...args: unknown[]) => {
              try {
                refuse()
              } catch (error) {
                return Promise.reject(error)
              }
              const need = typeof key === 'string' ? requirementOf(serviceKey, key) : undefined
              if (need && !holds(invoker(), need.invoker)) {
                const message = `Whoever set this call off may not use ${String(key)}, which needs ${need.invoker}.`
                if (need.refusal === 'throw') throw new Error(message)
                if (need.refusal === 'reject') return Promise.reject(new Error(message))
                return Promise.resolve({ ok: false, code: 'not_permitted', message })
              }
              if (typeof key === 'string') callers.push({ method: key, by: invoker().clientId })
              const passed = args.map(delivered)
              const instead = typeof key === 'string' ? held.get(key) : undefined
              return instead ? instead((...again: unknown[]) => value.apply(target, again), ...passed) : value.apply(target, passed)
            }
          },
        }) as T
      : service
  // A panel's subscribe (which loads its model and view) and each action are calls of their own, as BuildDog makes them.
  const served = (server: SurfacePanelServer): SurfacePanelServer => ({
    id: server.id,
    subscribe: (viewer) => call(() => server.subscribe(viewer), viewer.invoker),
    reopen: (viewerId, args) => call(() => server.reopen(viewerId, args)),
    receive: (viewerId, up, by) => call(() => server.receive(viewerId, up, by), by),
    unsubscribe: (viewerId) => server.unsubscribe(viewerId),
  })
  const gatedHost = new Proxy(host, {
    get(target, key) {
      const value = Reflect.get(target, key)
      if (key === 'getService' || key === 'requireService')
        return (...args: unknown[]) => gate(value.apply(target, args), (args[0] as { key?: string } | undefined)?.key)
      if (key === 'getWorkspaceGitInfo' || key === 'listChatRuntimes') return gate({ [key]: value.bind(target) })[key]
      if (key === 'registerPanels') {
        // The fake host waits on a panel's `settled` before a viewer draws, so it is handed on.
        return (panels: ReadonlyArray<{ id: string; server: SurfacePanelServer; settled?: () => Promise<void> }>) =>
          value.call(
            target,
            panels.map((panel) => ({ id: panel.id, server: served(panel.server), ...(panel.settled ? { settled: () => panel.settled?.() } : {}) })),
          )
      }
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return {
    host: gatedHost,
    /** Runs the worker's start as its own work, which never ends. */
    own: <T>(work: () => T): T => calls.run(OWN, work),
    /** Runs one call, which ends when it answers. */
    call,
    held,
    callers,
  }
}

export type SetupOptions = {
  storage?: { global?: Record<string, unknown>; workspaces?: Record<string, Record<string, unknown>> }
  clock?: number
  capabilities?: readonly string[]
  /** Runs before the worker starts, as BuildDog would have done before it. */
  before?: (fake: ReturnType<typeof createFakeMainHost>) => void
  /** How long a press waits for a chat to start (ms). */
  startBound?: number
}

export async function setup(options: SetupOptions = {}) {
  let clock = options.clock ?? Date.UTC(2026, 11, 7, 9, 0)
  const fake = createFakeMainHost({
    manifest,
    workspaces: [
      { id: 'ws-app', name: 'App', folderPath: ROOT, mode: 'standard' },
      { id: 'ws-tree', name: 'Login form', folderPath: TREE, mode: 'standard' },
      { id: 'ws-site', name: 'Site', folderPath: SITE, mode: 'standard' },
    ],
    now: () => clock,
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.capabilities ? { capabilities: options.capabilities } : {}),
  })
  fake.services.workspaces.setGitInfo('ws-app', { branch: 'main', remotes: [] })
  fake.services.workspaces.setGitInfo('ws-tree', { branch: 'agent/login-form', remotes: [] })
  fake.services.workspaces.setGitInfo('ws-site', { branch: 'agent/new-header', remotes: [] })
  options.before?.(fake)
  const calls = gated(fake.host)
  const worker = calls.own(() =>
    createWorker(calls.host, {
      now: () => clock,
      // The fake puts a worktree at `<project>-worktrees/<name>`.
      projectOf: (folder) => folder.replace(/-worktrees\/[^/]+$/, ''),
      defaultBase: async () => 'origin/main',
      sendWait: 20,
      ...(options.startBound !== undefined ? { startBound: options.startBound } : {}),
    }),
  )
  await worker.resumed
  const call = (name: string, args: Record<string, unknown>, metadata: McpConnectionMetadata = asChat('agent-author', 'ws-tree')) =>
    calls.call(() => fake.tools.call(name, args, metadata))
  return {
    fake,
    worker,
    reviews: worker.reviews,
    call,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
    chats: () => fake.services.conversations.all(),
    /** The clients that set off each call of a host method, such as `create`, that BuildDog let through. */
    callersOf: (method: string) => calls.callers.filter((each) => each.method === method).map((each) => each.by),
    /** The review as stored. */
    review: (id = 'r1') => fake.services.storage.peek(`review.${id}`, ROOT) as Review,
    /**
     * Holds every call of a host method by its name, such as `create` (a chat)
     * or `request` (GitHub), until `release` is called. `reached` resolves at
     * the first call. With `answer`, BuildDog answers that instead.
     *
     * With `{ slow: true }`, the call reaches BuildDog at once, and only its
     * answer is held: a BuildDog that is slow to answer. A call that a press
     * makes must reach BuildDog before the press answers, or BuildDog refuses
     * it, as the testing kit does too. So a call that the press made in time
     * is held this way.
     */
    hold(method: string, answer?: unknown, { slow = false }: { slow?: boolean } = {}) {
      let release = (): void => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      let reached = (): void => {}
      const hit = new Promise<void>((resolve) => {
        reached = resolve
      })
      calls.held.set(method, async (real, ...args) => {
        reached()
        const answered = slow && answer === undefined ? real(...args) : undefined
        await gate
        if (answered !== undefined) return answered
        return answer === undefined ? real(...args) : answer
      })
      return {
        reached: hit,
        release: () => {
          calls.held.delete(method)
          release()
        },
      }
    },
    /**
     * Makes the panel's redraws of an open review throw from the moment that
     * `method` of `target` answers until `heal` is called, as a redraw that
     * fails after a press has done what it cannot take back would. A redraw is
     * told apart from other reads of a review by the panel's `showDetail` on
     * the stack, so the post and the send that a press leaves running read
     * the review as before.
     */
    breakRedrawsAfter(target: object, method: string) {
      const reviews = worker.reviews as { get: (...args: unknown[]) => Promise<unknown> }
      const read = reviews.get
      let broken = false
      reviews.get = (...args) => (broken && /showDetail/.test(new Error().stack ?? '') ? Promise.reject(new Error('The redraw failed.')) : read(...args))
      const holder = target as Record<string, (...args: unknown[]) => Promise<unknown>>
      const real = holder[method] as (...args: unknown[]) => Promise<unknown>
      holder[method] = async (...args) => {
        const answer = await real.apply(target, args)
        broken = true
        return answer
      }
      return {
        heal: () => {
          broken = false
          holder[method] = real
          reviews.get = read
        },
      }
    },
    /** Waits for the worker's work, and for the panel to send what it made of it. */
    settle: async () => {
      // The panel's work can set the reviews' going, and the other way round.
      for (let round = 0; round < 10; round++) {
        await worker.reviews.idle()
        await worker.door.idle()
      }
    },
    /** Ends a reviewer chat's turn, as the agent stopping would. */
    endTurn: async (ref: { workspaceId: string; agentId: string }) => {
      fake.services.conversations.emitEvent(ref, { type: 'turn_started' })
      fake.services.conversations.emitEvent(ref, { type: 'turn_completed', payload: { text: 'Done.' } })
      await worker.reviews.idle()
    },
  }
}

export const asChat = (agentId: string, workspaceId = 'ws-app', cliId = 'claude-code'): McpConnectionMetadata => ({
  kind: 'studio-agent',
  verified: true,
  cliId,
  workspaceId,
  agentId,
})

/** A reviewer's identity, as its tool calls carry it. */
export const asReviewer = (review: Review, i = 0): McpConnectionMetadata => {
  const reviewer = review.reviewers[i]
  if (!reviewer) throw new Error(`Review ${review.id} has no reviewer ${i}.`)
  return asChat(reviewer.agentId, reviewer.workspaceId, reviewer.cli)
}

export const textOf = (result: McpToolResult): string => result.content.map((part) => (part.type === 'text' ? part.text : '')).join('\n')

export function finding(more: Partial<Finding> = {}): Record<string, unknown> {
  return {
    file: 'src/login.ts',
    line: 12,
    severity: 'medium',
    title: 'The form submits twice',
    detail: 'The handler is bound on every render.',
    ...more,
  }
}

/** Presses the row of the door's list that `label` names, as the person does in the sidebar. */
export async function choose(view: OpenedSurface, label: string): Promise<void> {
  const row = view.nav()?.items.find((item) => item.label === label)
  if (!row) throw new Error(`The list has no row "${label}".`)
  await view.selectNavRow(row.id)
}
