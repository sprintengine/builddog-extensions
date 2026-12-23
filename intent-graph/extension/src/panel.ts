// The panel beside a chat. Its shared model holds a timeline for each chat that
// somebody looks at now, and each viewer's own data says which chat that is and
// what is open beside the timeline.
//
// BuildDog refuses what a viewer's action set going once the action has
// answered. So the following, the reading and the drawing run as the worker's
// own work, which runs as the person who approved the extension. That is more
// than a paired device may hold, so a viewer that may not read chats is turned
// away before it is sent anything.

import { AsyncResource } from 'node:async_hooks'

import type {
  ActivityChatRef,
  ActivityChatSummary,
  ActivityStepItems,
  ActivityStepsFrame,
  ModuleActivityService,
  ModuleStorageService,
  ModuleTextGenerationService,
} from '@builddog/extension-sdk'
import { definePanel, type JsonObject, type SurfacePanel, type SurfaceViewWriter, type TimelineItem } from '@builddog/extension-sdk/surfaces'

import { type Detail, detailOf, ioRoom, NO_DETAIL, NOTHING_OPEN, noted, type OpenCall, openCall } from './detail'
import { lastDrawn, refOf, timelineItems } from './items'
import { layout } from './layout'
import { type ChatLog, createLog } from './log'
import { cut } from './text'
import { createTitles, type Titles } from './titles'
import { NEWEST, type Part, type Shown, showPart, STEP_BACK } from './window'

/** The panel's id in extension.json. */
export const PANEL_ID = 'graph'

/** The room for every timeline together, out of the 448 KiB of a shared model. */
export const ITEMS_ROOM = 400 * 1024
const TURNS = 10
/** How many empty pages one press reads past. */
const EMPTY_PAGES = 5
/** A Select takes 500. */
const MAX_CHATS = 200

export type ChatModel = {
  id: string
  loading: boolean
  empty: boolean
  drawn: boolean
  earlier: boolean
  reading: boolean
  later: boolean
  problem: string
  hasProblem: boolean
  items: TimelineItem[]
}

export type GraphModel = {
  old: boolean
  finding: boolean
  none: boolean
  many: boolean
  problem: string
  hasProblem: boolean
  options: { value: string; label: string }[]
  chats: ChatModel[]
}

const EMPTY: GraphModel = {
  old: false,
  finding: false,
  none: false,
  many: false,
  problem: '',
  hasProblem: false,
  options: [],
  chats: [],
}

type Viewer = {
  chat: string | null
  /** Whether the viewer was taken to the newest item of the chat that it shows. */
  atEnd: boolean
  item: string | null
  open: boolean
  call: string | null
  io: OpenCall
  /** The detail as it was last sent. */
  sent: string
}

type Follow = {
  ref: ActivityChatRef
  log: ChatLog
  titles: Titles | null
  stop: () => void
  ready: boolean
  problem: string
  /** Whether the problem is that an earlier page could not be read, which leaves the rest as it is. */
  onlyEarlier: boolean
  part: Part
  shown: Shown
  held: ActivityStepItems
  reading: boolean
  /** Counts the snapshots, so that a page that was asked for before one is not added after it. */
  run: number
}

type Room = {
  workspaceId: string
  chats: ActivityChatSummary[] | null
  problem: string
  viewers: Map<string, Viewer>
  follows: Map<string, Follow>
  emptySince: number | null
  drawing: ReturnType<typeof setTimeout> | null
}

export type GraphOptions = {
  activity: ModuleActivityService | null
  storage: Pick<ModuleStorageService, 'get' | 'set'>
  generation: ModuleTextGenerationService | null
  shortTitles: () => boolean
  log?: (message: string) => void
  /** How often the panel looks for viewers that came or went (ms). */
  sweepMs?: number
  /** How long a chat is still followed once nobody looks, which outlasts a dropped connection (ms). */
  lingerMs?: number
  drawMs?: number
  /** How long after a timeline is drawn the viewer is taken to its end (ms). */
  revealMs?: number
  gatherMs?: number
  itemsRoom?: number
}

export type GraphPanel = {
  panel: SurfacePanel<GraphModel>
  /** A chat started, stopped or was renamed. */
  chatsChanged(workspaceId: string | null): void
  settingsChanged(): void
  close(): void
  /** The chats that are followed now, for a test. */
  followed(): string[]
}

const nothingShown: Shown = { items: [], part: NEWEST, before: 0, after: 0 }

export function createGraphPanel(options: GraphOptions): GraphPanel {
  const { activity, sweepMs = 2_000, lingerMs = 10_000, drawMs = 80, revealMs = 200, itemsRoom = ITEMS_ROOM } = options
  const say = options.log ?? ((message: string) => console.warn(message))
  const ownWork = new AsyncResource('intent-graph')
  const own = <T>(work: () => T): T => ownWork.runInAsyncScope(work)
  const rooms = new Map<string, Room>()
  let sweeping: ReturnType<typeof setInterval> | null = null

  // --- Who looks at what ----------------------------------------------------

  function roomFor(workspaceId: string): Room {
    const known = rooms.get(workspaceId)
    if (known) return known
    const room: Room = { workspaceId, chats: null, problem: '', viewers: new Map(), follows: new Map(), emptySince: null, drawing: null }
    rooms.set(workspaceId, room)
    if (!sweeping) {
      sweeping = setInterval(() => {
        for (const each of [...rooms.values()]) sweep(each)
      }, sweepMs)
      sweeping.unref?.()
    }
    void listChats(room)
    return room
  }

  async function listChats(room: Room): Promise<void> {
    if (!activity) return
    const listed = await activity.listChats({ workspaceId: room.workspaceId }).catch(() => null)
    if (rooms.get(room.workspaceId) !== room) return
    if (listed?.ok) {
      room.chats = [...listed.chats].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CHATS)
      room.problem = ''
    } else room.problem = 'The chats of this workspace could not be read.'
    sweep(room)
    draw(room)
  }

  /** Match what is followed to who looks: BuildDog does not say when a viewer leaves. */
  function sweep(room: Room): void {
    const present = new Set(panel.viewers(room.workspaceId).map((viewer) => viewer.id))
    for (const id of room.viewers.keys()) if (!present.has(id)) room.viewers.delete(id)
    for (const id of present) viewerOf(room, id)
    const chats = room.chats
    if (chats)
      for (const [id, viewer] of room.viewers)
        if (viewer.chat === null || !chats.some((chat) => chat.agentId === viewer.chat)) show(room, id, viewer, chats[0]?.agentId ?? null)

    if (present.size === 0) {
      room.emptySince ??= Date.now()
      if (Date.now() - room.emptySince >= lingerMs) leave(room)
      return
    }
    room.emptySince = null
    const wanted = new Set([...room.viewers.values()].flatMap((viewer) => (viewer.chat === null ? [] : [viewer.chat])))
    for (const [id, follow] of room.follows)
      if (!wanted.has(id)) {
        end(follow)
        room.follows.delete(id)
        draw(room)
      }
    for (const id of wanted) if (!room.follows.has(id)) begin(room, id)
  }

  function viewerOf(room: Room, id: string): Viewer {
    let viewer = room.viewers.get(id)
    if (!viewer) {
      viewer = { chat: null, atEnd: false, item: null, open: false, call: null, io: NOTHING_OPEN, sent: '' }
      room.viewers.set(id, viewer)
    }
    return viewer
  }

  /** Writes a viewer's own data, unless it left a moment ago. */
  function toView(id: string, write: (view: SurfaceViewWriter) => void): void {
    try {
      write(panel.view(id))
    } catch {
      // The next sweep lets it go.
    }
  }

  function show(room: Room, id: string, viewer: Viewer, chat: string | null): void {
    if (viewer.chat === chat) return
    Object.assign(viewer, { chat, atEnd: false, item: null, open: false, call: null, io: NOTHING_OPEN, sent: '' })
    toView(id, (view) => {
      view.write('/view/open', false)
      view.write('/view/item', '')
      view.write('/view/chat', chat ?? '')
    })
    // The chat may be drawn already for somebody else, and then nothing else would take this viewer to its end.
    draw(room)
  }

  function leave(room: Room): void {
    for (const follow of room.follows.values()) end(follow)
    if (room.drawing) clearTimeout(room.drawing)
    rooms.delete(room.workspaceId)
    panel.forget(room.workspaceId)
    if (rooms.size > 0 || !sweeping) return
    clearInterval(sweeping)
    sweeping = null
  }

  // --- Following a chat -----------------------------------------------------

  function begin(room: Room, agentId: string): void {
    if (!activity) return
    const ref = { workspaceId: room.workspaceId, agentId }
    const generation = options.generation
    const log = createLog()
    const follow: Follow = {
      ref,
      log,
      titles: generation
        ? createTitles({
            ref,
            storage: options.storage,
            generate: (input) => generation.generate(input),
            enabled: options.shortTitles,
            changed: () => draw(room),
            ...(options.gatherMs === undefined ? {} : { gatherMs: options.gatherMs }),
          })
        : null,
      stop: () => {},
      ready: false,
      problem: '',
      onlyEarlier: false,
      part: NEWEST,
      shown: nothingShown,
      held: log.read(),
      reading: false,
      run: 0,
    }
    room.follows.set(agentId, follow)
    draw(room)
    try {
      follow.stop = activity.followSteps(ref, { turnLimit: TURNS }, (frame) => own(() => hear(room, follow, frame)))
    } catch {
      follow.problem = 'This chat could not be read.'
    }
  }

  function end(follow: Follow): void {
    follow.stop()
    follow.titles?.close()
  }

  function hear(room: Room, follow: Follow, frame: ActivityStepsFrame): void {
    if (room.follows.get(follow.ref.agentId) !== follow) return
    if (frame.type === 'synchronized') return
    if (frame.type === 'snapshot') {
      follow.log.snapshot(frame.page)
      follow.part = NEWEST
      follow.run += 1
      follow.reading = false
      follow.ready = true
    } else if (frame.type === 'changed') follow.log.change(frame)
    else {
      follow.problem = cut(frame.message, 400) || 'This chat could not be read.'
      follow.onlyEarlier = false
    }
    draw(room)
  }

  async function readEarlier(room: Room, follow: Follow): Promise<void> {
    if (!activity || follow.reading) return
    const { shown } = follow
    if (shown.before > 0) {
      const all = timelineItems(follow.held)
      follow.part = { from: all[Math.max(0, shown.before - STEP_BACK)]?.key ?? null, stays: true }
      draw(room)
      return
    }
    follow.reading = true
    follow.problem = ''
    follow.onlyEarlier = false
    draw(room)
    const { run } = follow
    for (let pages = 0; pages < EMPTY_PAGES; pages += 1) {
      const before = follow.log.before()
      if (before === null) break
      const read = await activity.steps(follow.ref, { before, turnLimit: TURNS }).catch(() => null)
      if (follow.run !== run) return
      if (!read?.ok) {
        say(`An earlier part of a chat could not be read: ${read?.code ?? 'failed'}`)
        follow.problem = 'The earlier steps could not be read.'
        follow.onlyEarlier = true
        break
      }
      follow.log.earlier(read.page)
      if (read.page.steps.length + read.page.messages.length + read.page.turns.length > 0) break
    }
    follow.reading = false
    follow.part = { from: timelineItems(follow.log.read())[0]?.key ?? null, stays: true }
    draw(room)
  }

  // --- Drawing --------------------------------------------------------------

  /** Many changes of a moment are drawn once. */
  function draw(room: Room, wait = drawMs): void {
    room.drawing ??= setTimeout(() => {
      room.drawing = null
      try {
        if (rooms.get(room.workspaceId) !== room) return
        panel.model(room.workspaceId).replace(modelOf(room))
      } catch (error) {
        // A model cannot change while a viewer that may only look has an action running.
        if (panel.viewers(room.workspaceId).length > 0) {
          say(`The panel is drawn again shortly: ${error instanceof Error ? error.message : String(error)}`)
          draw(room, 250)
        }
        return
      }
      for (const [id, viewer] of room.viewers) {
        drawDetail(room, id, viewer)
        reveal(room, id, viewer)
      }
    }, wait)
  }

  function modelOf(room: Room): GraphModel {
    const chats = room.chats ?? []
    const share = Math.floor(itemsRoom / Math.max(1, room.follows.size))
    return {
      old: false,
      finding: room.chats === null && !room.problem,
      none: room.chats !== null && chats.length === 0,
      many: chats.length > 1,
      problem: room.problem,
      hasProblem: room.problem !== '',
      options: chats.map((chat) => ({ value: chat.agentId, label: cut(chat.title.trim(), 100) || 'Untitled chat' })),
      chats: [...room.follows].map(([id, follow]) => chatModel(id, follow, share)),
    }
  }

  function chatModel(id: string, follow: Follow, room: number): ChatModel {
    follow.held = follow.log.read()
    follow.titles?.offer(follow.held.steps)
    follow.shown = showPart(
      timelineItems(follow.held, (stepId) => follow.titles?.titleOf(stepId)),
      follow.part,
      room,
    )
    follow.part = follow.shown.part
    const { items, before, after } = follow.shown
    const more = before > 0 || follow.log.before() !== null
    return {
      id,
      loading: !follow.ready && !follow.problem,
      empty: follow.ready && items.length === 0 && !more,
      drawn: items.length > 0,
      earlier: follow.ready && more,
      reading: follow.reading,
      later: after > 0,
      problem: follow.problem,
      hasProblem: follow.problem !== '',
      items,
    }
  }

  /** The detail follows its item while it is open, since a step gains calls as it runs. */
  function drawDetail(room: Room, id: string, viewer: Viewer): void {
    const follow = viewer.chat === null ? undefined : room.follows.get(viewer.chat)
    if (!follow || !viewer.open || viewer.item === null) return
    const detail = detailOf(follow.held, viewer.item, viewer.call, viewer.io)
    // What the agent was saying becomes the words of its next step: the person goes on reading it here.
    if (detail) sendDetail(id, viewer, detail)
  }

  function sendDetail(id: string, viewer: Viewer, detail: Detail): void {
    const text = JSON.stringify(detail)
    if (text === viewer.sent) return
    viewer.sent = text
    toView(id, (view) => view.write('/view/detail', detail))
  }

  /**
   * A timeline opens at its start, and what the agent does now is at its end.
   * It brings an item into view when the selection moves after it was drawn, so
   * the newest item is selected a moment later.
   */
  function reveal(room: Room, id: string, viewer: Viewer): void {
    const follow = viewer.chat === null ? undefined : room.follows.get(viewer.chat)
    if (!follow || viewer.atEnd || follow.shown.items.length === 0) return
    viewer.atEnd = true
    setTimeout(() => {
      const last = lastDrawn(follow.shown.items)
      if (viewer.item === null && viewer.chat === follow.ref.agentId && last) toView(id, (view) => view.write('/view/item', last))
    }, revealMs)
  }

  // --- What a viewer does ---------------------------------------------------

  type Press = { context: Readonly<Record<string, unknown>>; workspaceId: string | null; viewer: { id: string } }

  /** The viewer that pressed, its room and the chat that it shows. */
  function pressed({ workspaceId, viewer }: Press) {
    if (workspaceId === null) return null
    const room = own(() => roomFor(workspaceId))
    const state = viewerOf(room, viewer.id)
    return { room, state, follow: state.chat === null ? undefined : room.follows.get(state.chat) }
  }

  const GONE = 'That is no longer in this chat.'

  const panel: SurfacePanel<GraphModel> = definePanel<GraphModel>({
    id: PANEL_ID,
    layout,
    load: (workspaceId) => (activity ? { ...EMPTY, finding: workspaceId !== null, none: workspaceId === null } : { ...EMPTY, old: true }),
    view({ workspaceId, invoker }): JsonObject {
      if (invoker.clientId !== 'owner' && !invoker.grants.includes('conversation:read'))
        throw new Error(`${invoker.deviceName ?? 'This device'} may not read the chats on this machine.`)
      // The viewer counts as one as soon as this has answered.
      if (activity && workspaceId !== null) own(() => setTimeout(() => sweep(roomFor(workspaceId)), 0))
      return { chat: '', item: '', open: false, detail: NO_DETAIL }
    },
    // None of these changes what an agent did, so a viewer that may only look can do them all.
    viewActions: {
      'chat.choose': (event) => {
        const at = pressed(event)
        const chat = event.context.$event
        if (!at?.room.chats?.some((each) => each.agentId === chat)) return event.edit.refuse('That chat is no longer here.')
        own(() => show(at.room, event.viewer.id, at.state, chat as string))
        own(() => setTimeout(() => sweep(at.room), 0))
      },
      'chat.retry': (event) => {
        const at = pressed(event)
        if (!at?.follow) return
        const { room, follow } = at
        own(() => {
          if (follow.onlyEarlier) return void readEarlier(room, follow)
          end(follow)
          room.follows.delete(follow.ref.agentId)
          begin(room, follow.ref.agentId)
        })
      },
      'chat.earlier': (event) => {
        const at = pressed(event)
        if (at?.follow) own(() => void readEarlier(at.room, at.follow as Follow))
      },
      'chat.latest': (event) => {
        const at = pressed(event)
        if (!at?.follow) return
        at.follow.part = NEWEST
        Object.assign(at.state, { atEnd: false, item: null })
        event.view.write('/view/item', '')
        own(() => draw(at.room))
      },
      'item.open': (event) => {
        const at = pressed(event)
        const key = (event.context.$event as { key?: unknown } | undefined)?.key
        const detail = at?.follow && typeof key === 'string' ? detailOf(at.follow.held, key) : null
        if (!at || !detail) return event.edit.refuse(GONE)
        Object.assign(at.state, { item: key, open: true, call: null, io: NOTHING_OPEN })
        event.view.write('/view/item', key as string)
        sendDetail(event.viewer.id, at.state, detail)
        event.view.write('/view/open', true)
      },
      'item.close': (event) => {
        const at = pressed(event)
        if (at) Object.assign(at.state, { open: false, call: null, io: NOTHING_OPEN })
        event.view.write('/view/open', false)
      },
      'call.open': async (event) => {
        const at = pressed(event)
        const id = event.context.call
        const ref = at?.state.item ? refOf(at.state.item) : null
        const call = at?.follow?.held.steps.find((step) => step.id === ref?.id)?.calls.find((each) => each.id === id)
        if (!activity || !at?.follow || !at.state.item || !call) return event.edit.refuse(GONE)
        const { state, follow, room } = at
        const again = () => {
          // The viewer changed its own copy as it was pressed, so the detail goes out even when it is as it was.
          state.sent = ''
          drawDetail(room, event.viewer.id, state)
        }
        const opens = event.context.$event === true
        // One call is open at a time, so that it has the room that a view leaves.
        Object.assign(state, { call: opens ? call.id : null, io: opens ? noted('Reading…') : NOTHING_OPEN })
        again()
        if (!opens) return
        // Asked for as the viewer, so that BuildDog checks what the viewer may read.
        const read = await activity.stepDetail(follow.ref, call.id).catch(() => null)
        if (state.call !== call.id || !state.item) return
        const detail = detailOf(follow.held, state.item, call.id)
        state.io =
          read?.ok && detail
            ? openCall(call, read.detail, ioRoom(detail))
            : noted(
                read && !read.ok && read.code === 'not_found'
                  ? call.status === 'running'
                    ? 'This call is still running.'
                    : 'Nothing was kept of this call.'
                  : 'This call could not be read.',
              )
        again()
      },
    },
  })

  return {
    panel,
    chatsChanged(workspaceId) {
      const room = workspaceId === null ? undefined : rooms.get(workspaceId)
      if (room) own(() => void listChats(room))
    },
    settingsChanged() {
      own(() => {
        for (const room of rooms.values()) draw(room)
      })
    },
    close() {
      for (const room of [...rooms.values()]) leave(room)
    },
    followed: () => [...rooms.values()].flatMap((room) => [...room.follows.keys()]),
  }
}
