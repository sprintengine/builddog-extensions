// What the door knows and does, apart from how it draws it: the board for its
// filter, the sidebar's rows, the open task or the archive, and every change
// the person makes. The view (view.ts) draws this state and calls these
// actions. Nothing here touches the page, so the tests drive it on the SDK's
// fake frame.
//
// The worker says when the board changed, and the door reads it again: the
// board, and the open task or the archive with it. Reads that the signals ask
// for close together run once.

import type { ExtensionMountContext } from '@builddog/extension-sdk'

import {
  type AgentOption,
  type ArchivedRow,
  BOARD_CHANGED,
  type DetailView,
  type DoorBoard,
  EVERY,
  type StartChoice,
} from '../contract'
import type { Lane } from '../model'
import { createDoorClient, type DoorAnswer, type DoorClient } from './client'
import { boardNav, projectOfFilter } from './nav'

/** How long the door waits after a signal before it reads the board, so that a burst of changes is read once (ms). */
export const RELOAD_DELAY_MS = 150
/** The tasks that the door asks a cut lane to draw: those it added or moved last. */
const KEEP = 10

export type EditDraft = { title: string; body: string; titleWas: string; bodyMark: string }

export type Drawer =
  | { kind: 'task'; id: string; detail: DetailView | null; edit: EditDraft | null; notice: string }
  | { kind: 'archive'; rows: ArchivedRow[]; more: string }

export type Dialog = { kind: 'delete'; id: string; title: string } | { kind: 'feature'; project: string }

export type DoorState = {
  /** The filter that the door shows, or asks for while its board loads. */
  filter: string
  board: DoorBoard | null
  /** Why the board could not be read, when it could not. */
  failure: string
  agents: AgentOption[]
  /** The project that a new task goes in while every project is shown, by its key. */
  addProject: string
  drawer: Drawer | null
  dialog: Dialog | null
}

export type DoorApp = ReturnType<typeof createDoorApp>

export type DoorAppOptions = {
  client?: DoorClient
  /** Stands in for the timer that gathers signals, for tests. */
  schedule?: (work: () => void, ms: number) => () => void
}

type Studio = Pick<ExtensionMountContext, 'methods' | 'host' | 'nav' | 'on'>

export function createDoorApp(studio: Studio, options: DoorAppOptions = {}) {
  const client = options.client ?? createDoorClient(studio)
  const schedule =
    options.schedule ??
    ((work: () => void, ms: number) => {
      const timer = setTimeout(work, ms)
      return () => clearTimeout(timer)
    })
  const state: DoorState = { filter: '', board: null, failure: '', agents: [], addProject: '', drawer: null, dialog: null }
  const listeners = new Set<() => void>()
  const changed = (): void => {
    for (const listener of listeners) listener()
  }
  /** The tasks that this door added or moved last, newest last. */
  let kept: string[] = []
  const keep = (id: string): void => {
    kept = [...kept.filter((each) => each !== id), id].slice(-KEEP)
  }
  const disposers: Array<() => void> = []

  /** Tells the person why something was refused, in the window's own toast. */
  const tell = (message: string): void => {
    void studio.host.call('toast', { tone: 'error', message }).catch(() => undefined)
  }
  /** The value of an answer, or null after telling the person why there is none. */
  const answered = <T>(answer: DoorAnswer<T>): T | null => {
    if (answer.ok) return answer.value
    tell(answer.message)
    return null
  }

  const setNav = async (): Promise<void> => {
    if (!studio.nav || !state.board) return
    try {
      await studio.nav.set(boardNav(state.board.filters, state.board.filter))
    } catch {
      // A window that cannot show the list still shows the board.
    }
  }

  /** The project that a new task goes in: the one shown, else the one chosen beside the field. */
  const projectForAdd = (): string => {
    const board = state.board
    if (!board) return ''
    return projectOfFilter(board.filter, board.filters) || state.addProject
  }

  const fixAddProject = (): void => {
    const projects = state.board?.filters.filter((row) => !row.feature && row.key !== EVERY) ?? []
    if (!projects.some((row) => row.project === state.addProject)) state.addProject = projects[0]?.project ?? ''
  }

  // --- Reading -----------------------------------------------------------------

  let reading: Promise<void> | null = null
  let again = false

  const readOnce = async (): Promise<void> => {
    const asked = state.filter
    const answer = await client.read('board.get', { ...(asked ? { filter: asked } : {}), keep: kept })
    // The person chose another filter meanwhile, and that choice reads the board again.
    if (state.filter !== asked) return
    if (!answer.ok) {
      state.failure = answer.message
      changed()
      return
    }
    state.board = answer.value
    state.filter = answer.value.filter
    state.failure = ''
    fixAddProject()
    // The rows' progress changes with the board, so the list is set again on every read.
    await setNav()
    const drawer = state.drawer
    if (drawer?.kind === 'task') {
      const detail = await client.read('task.get', { id: drawer.id })
      // The person may have closed the drawer, or opened another task, meanwhile.
      if (state.drawer === drawer) {
        if (detail.ok) drawer.detail = detail.value
        else state.drawer = null
      }
    } else if (drawer?.kind === 'archive') {
      const archived = await client.read('archive.list', { filter: state.filter })
      if (state.drawer === drawer && archived.ok) {
        drawer.rows = archived.value.rows
        drawer.more = archived.value.more
      }
    }
    changed()
  }

  /** Reads the board and what the drawer shows. A read asked for while one runs runs once more after it. */
  const reload = (): Promise<void> => {
    again = true
    reading ??= (async () => {
      try {
        while (again) {
          again = false
          await readOnce()
        }
      } finally {
        reading = null
      }
    })()
    return reading
  }

  let pending: (() => void) | null = null
  const reloadSoon = (): void => {
    if (pending) return
    pending = schedule(() => {
      pending = null
      void reload()
    }, RELOAD_DELAY_MS)
  }

  /** Runs a change, tells the person when it was refused, and reads the board again either way. */
  const change = async <T>(work: () => Promise<DoorAnswer<T>>): Promise<T | null> => {
    const answer = await work()
    const value = answered(answer)
    await reload()
    return value
  }

  // --- The actions ---------------------------------------------------------------

  const app = {
    state,
    /** Hears every change of the state, to draw it. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    /** Reads the board on the filter that the door showed last, and starts hearing the worker and the sidebar. */
    async start(): Promise<void> {
      const subscriptions = [
        studio.on('push', ({ topic }) => {
          if (topic === BOARD_CHANGED) reloadSoon()
        }),
        // The sidebar lists every open project, so it changes when one opens or closes.
        studio.on('workspace.created', () => reloadSoon()),
        studio.on('workspace.removed', () => reloadSoon()),
        studio.on('nav.select', ({ id }) => {
          void app.select(id)
        }),
        studio.on('nav.create', () => {
          const project = state.board ? projectOfFilter(state.board.filter, state.board.filters) : ''
          if (project) {
            state.dialog = { kind: 'feature', project }
            changed()
          }
        }),
      ]
      for (const subscription of subscriptions) disposers.push(() => subscription.dispose())
      const agents = client.read('agents.list', {})
      await reload()
      const listed = await agents
      if (listed.ok) {
        state.agents = listed.value.agents
        changed()
      }
    },

    stop(): void {
      pending?.()
      for (const dispose of disposers.splice(0)) dispose()
      listeners.clear()
    },

    /** Shows a filter: every project, a project or a feature. The door opens on it next time. */
    async select(filter: string): Promise<void> {
      if (!filter || filter === state.filter) return
      state.filter = filter
      if (state.drawer?.kind === 'archive') state.drawer = null
      changed()
      await reload()
      // Only the person's own choice is remembered, and a viewer that may not change the board does not keep one.
      if (state.board?.filter === filter) await client.operate('board.remember', { filter })
    },

    chooseAddProject(project: string): void {
      state.addProject = project
      changed()
    },

    /** Adds a task to Triage, in the project and feature shown, or in the project chosen beside the field. True when it was added. */
    async addTask(title: string): Promise<boolean> {
      const trimmed = title.trim()
      if (!trimmed) return false
      const project = projectForAdd()
      if (!project) {
        tell('Choose the project that the task goes in.')
        return false
      }
      const feature = state.filter.startsWith('f:') ? { feature: state.filter.slice(2) } : {}
      const added = answered(await client.operate('task.add', { title: trimmed, project, ...feature }))
      // The new task is drawn even when its lane is cut, so it is kept before the board is read again.
      if (added) keep(added.id)
      await reload()
      return added !== null
    },

    async addFeature(name: string): Promise<boolean> {
      const dialog = state.dialog
      if (dialog?.kind !== 'feature' || !name.trim()) return false
      const answer = await client.operate('feature.add', { project: dialog.project, name: name.trim() })
      const added = answered(answer)
      if (!added) return false
      state.dialog = null
      await app.select(added.filter)
      return true
    },

    /** Moves a card to a lane, before or after another card of it. */
    async move(id: string, lane: Lane, place: { before?: string; after?: string }, from?: Lane): Promise<void> {
      keep(id)
      await change(() => client.operate('task.move', { id, lane, ...place, ...(from ? { from } : {}) }))
    },

    async openTask(id: string): Promise<void> {
      const drawer: Drawer = { kind: 'task', id, detail: null, edit: null, notice: '' }
      state.drawer = drawer
      changed()
      const detail = await client.read('task.get', { id })
      if (state.drawer !== drawer) return
      if (detail.ok) drawer.detail = detail.value
      else {
        tell(detail.message)
        state.drawer = null
      }
      changed()
    },

    async openArchive(): Promise<void> {
      const drawer: Drawer = { kind: 'archive', rows: [], more: '' }
      state.drawer = drawer
      changed()
      const archived = await client.read('archive.list', { filter: state.filter || EVERY })
      if (state.drawer !== drawer) return
      if (archived.ok) {
        drawer.rows = archived.value.rows
        drawer.more = archived.value.more
      } else tell(archived.message)
      changed()
    },

    closeDrawer(): void {
      state.drawer = null
      changed()
    },

    async archive(id: string, archived: boolean): Promise<void> {
      await change(() => client.operate('task.archive', { id, archived }))
    },

    askDelete(id: string, title: string): void {
      state.dialog = { kind: 'delete', id, title }
      changed()
    },

    closeDialog(): void {
      state.dialog = null
      changed()
    },

    async confirmDelete(): Promise<void> {
      const dialog = state.dialog
      if (dialog?.kind !== 'delete') return
      state.dialog = null
      changed()
      const deleted = await change(() => client.operate('task.delete', { id: dialog.id }))
      if (deleted && state.drawer?.kind === 'task' && state.drawer.id === dialog.id) app.closeDrawer()
    },

    async done(id: string): Promise<void> {
      await change(() => client.operate('task.move', { id, lane: 'done', from: 'in_review' }))
    },

    /** Sends a task in review back to its chat with the owner's note. True when it went. */
    async sendBack(id: string, note: string): Promise<boolean> {
      if (!note.trim()) {
        tell('Write what the agent should change first.')
        return false
      }
      const sent = await change(() => client.operate('task.send-back', { id, note }))
      if (!sent) return false
      if (state.drawer?.kind === 'task' && state.drawer.id === id) {
        state.drawer.notice = sent.delivered ? '' : (sent.reason ?? '')
        changed()
      }
      return true
    },

    async note(id: string, text: string): Promise<boolean> {
      if (!text.trim()) return false
      return (await change(() => client.operate('task.note', { id, text }))) !== null
    },

    async link(id: string, url: string): Promise<boolean> {
      if (!url.trim()) return false
      return (await change(() => client.operate('task.link', { id, url: url.trim() }))) !== null
    },

    async setStart(id: string, choice: StartChoice, at?: number): Promise<void> {
      await change(() => client.operate('task.start', { id, choice, ...(at !== undefined ? { at } : {}) }))
    },

    /** The task's own agent, or the board's when `cli` is empty. */
    async setTaskAgent(id: string, cli: string, model: string): Promise<void> {
      await change(() => client.operate('task.agent', { id, ...(cli ? { cli, ...(model ? { model } : {}) } : {}) }))
    },

    async editStart(id: string): Promise<void> {
      const drawer = state.drawer
      if (drawer?.kind !== 'task' || drawer.id !== id) return
      const edit = answered(await client.read('task.edit-start', { id }))
      if (!edit || state.drawer !== drawer) return
      drawer.edit = edit
      changed()
    },

    editCancel(): void {
      if (state.drawer?.kind === 'task') state.drawer.edit = null
      changed()
    },

    async editSave(title: string, body: string): Promise<boolean> {
      const drawer = state.drawer
      if (drawer?.kind !== 'task' || !drawer.edit) return false
      if (!title.trim()) {
        tell('A task needs a title.')
        return false
      }
      const { titleWas, bodyMark } = drawer.edit
      const saved = answered(await client.operate('task.edit', { id: drawer.id, title, body, titleWas, bodyMark }))
      if (!saved) return false
      drawer.edit = null
      await reload()
      return true
    },

    /** The board's agent: a runtime and its model, or none, which also stops the board picking up tasks, since it would have nothing to start them on. */
    async setBoardAgent(cli: string, model: string): Promise<void> {
      const patch = cli ? { cli, model: model || null } : { cli: null, model: null, pickUpReady: false }
      await change(() => client.operate('settings.set', patch))
    },

    async setPickUp(on: boolean): Promise<void> {
      await change(() => client.operate('settings.set', { pickUpReady: on }))
    },

    /** Brings a chat forward in the window. */
    async openChat(chat: { workspaceId: string; agentId: string }): Promise<void> {
      try {
        const answer = await studio.host.call('tabs.focus', { workspaceId: chat.workspaceId, kind: 'chat', id: chat.agentId })
        // The phone, among others, has no chat to bring forward, and says so.
        if (!answer?.focused) tell('That chat cannot be opened here.')
      } catch (error) {
        tell(error instanceof Error ? error.message : 'That chat could not be opened.')
      }
    },

    /** Opens a web address in the person's browser. BuildDog allows it only right after the person's press in the door. */
    async openLink(url: string): Promise<void> {
      // The SDK that the extension builds against does not list this method yet, and the frame takes it by its name.
      const call = studio.host.call as unknown as (method: string, params: unknown) => Promise<{ opened?: boolean } | undefined>
      try {
        const answer = await call('links.open', { url })
        if (!answer?.opened) tell('That link could not be opened.')
      } catch (error) {
        tell(error instanceof Error ? error.message : 'That link could not be opened.')
      }
    },

    /** Reads everything again now. */
    reload,
  }
  return app
}
