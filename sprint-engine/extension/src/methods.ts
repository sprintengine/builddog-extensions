// The methods that the door calls, which the worker serves.
//
// The door is a frame: it reads the board through these methods and changes
// it through the owner's operations, and the worker sends every open door a
// signal (`board.changed`) when anything on the board changed, so that it
// reads what it shows again. What a door sends is untrusted, so each method
// takes only the fields it knows, and the owner's operations check each one
// as they check an agent's tool call.
//
// The board holds every project's tasks. A door names a project by its key
// and a feature by its id, and the worker finds the project's folder again.
// Whatever a door does to a task, it does in that task's own project, because
// each task names its project itself.
//
// BuildDog lets a door call an `operate` method only when whoever opened it
// may operate the extension, and tells the method no more than which client
// called. So a change that starts, stops or messages a chat is the board's
// own work for anyone who may change the board.

import type { MainHost, ModuleMethodContext, ModuleMethodParsed, ModuleMethodRegistrations, ModuleStorageService } from '@builddog/extension-sdk'

import { type BoardState, detailView, editOf, archivedView, filterKnown, fittedBoard, projectOfKey, settingsView } from './board'
import { pullRequestNumber } from './cards'
import { type AgentOption, BOARD_CHANGED, EVERY, type SprintMethods } from './contract'
import { chatTarget } from './detail'
import type { Engine, Guard } from './engine'
import { OpError } from './errors'
import type { Launcher } from './launcher'
import { LANES, type Lane } from './model'
import type { Owner, OwnerAnswer, StartInput } from './owner'
import type { Projects } from './projects'
import type { LimitSource } from './sources'

/** Where the filter that the door showed last is kept, in the extension's own storage. */
export const FILTER_KEY = 'door.filter'
/** The tasks that a cut lane draws for the door, beside the first ones: those it just added or moved. */
const KEEP_MAX = 10
const HOUR = 3_600_000

export type DoorMethodsDeps = {
  engine: Engine
  launcher: Launcher
  owner: Owner
  projects: Projects
  limits: LimitSource
  storage: ModuleStorageService
  now: () => number
  log: (message: string) => void
  /** The agent runtimes that a chat can run on, where BuildDog says. */
  agents: () => Promise<AgentOption[]>
}

type Fields = Record<string, unknown>
type Answer<R> = { ok: true; result: R } | { ok: false; code: string; message: string }

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isLane = (value: unknown): value is Lane => typeof value === 'string' && (LANES as readonly string[]).includes(value)
const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** Takes any object: the owner's operations check each field. */
const fields = <P>(value: unknown): ModuleMethodParsed<P> =>
  isRecord(value) ? { ok: true, params: value as P } : value === undefined ? { ok: true, params: {} as P } : { ok: false, message: 'The call’s fields could not be read.' }

const refuse = (code: string, message: string): { ok: false; code: string; message: string } => ({ ok: false, code, message })

/** The owner's answer, with only the task's id as its result. */
const idOf = (answer: OwnerAnswer<{ id: string }>): Answer<{ id: string }> => (answer.ok ? { ok: true, result: { id: answer.result.id } } : answer)

export function createDoorMethods(deps: DoorMethodsDeps): ModuleMethodRegistrations<SprintMethods> {
  const { engine, launcher, owner, projects } = deps

  const readBoard = async (): Promise<BoardState> => {
    const [index, settings, activity, open] = await Promise.all([
      engine.readIndex(),
      engine.settings(),
      launcher.activity(),
      projects.open().catch((error: unknown) => {
        deps.log(`Sprint Engine could not list the open projects: ${error instanceof Error ? error.message : String(error)}`)
        return [] as string[]
      }),
    ])
    // A project is listed while it has tasks or features, or while one of its workspaces is open.
    const known = [...new Set([...index.rows.map((row) => row.project), ...index.features.map((feature) => feature.project), ...open])]
    return { rows: index.rows, features: index.features, projects: known, settings, working: new Set(activity.working), now: deps.now() }
  }

  const remembered = async (): Promise<string> => {
    const stored = await deps.storage.get({ key: FILTER_KEY })
    return stored.ok && stored.found && typeof stored.value === 'string' ? stored.value : EVERY
  }

  /** The project's folder for its key, or a refusal that says to choose one. */
  const projectFor = (key: unknown, state: BoardState): string => {
    const project = typeof key === 'string' && key ? projectOfKey(key, state) : null
    if (!project) throw new OpError('not_allowed', 'Choose the project that the task goes in.')
    return project
  }

  /** Runs a method's work, and answers a refusal that it throws with its sentence. */
  const answering = async <R>(work: () => Promise<Answer<R>>): Promise<Answer<R>> => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof OpError) return refuse(error.code, error.message)
      throw error
    }
  }

  /** A task that is archived meanwhile is not moved: checked again under the board's lock. */
  const notArchived: Guard = (task) => {
    if (task.archived) throw new OpError('conflict', `Task ${task.id} is archived now, so it was not moved.`)
  }

  const startOf = (choice: unknown, at: unknown): StartInput | undefined => {
    if (choice === 'none') return null
    if (choice === 'now') return { kind: 'now' }
    if (choice === 'reset') return { kind: 'reset' }
    // A start at a set time without a moment begins on the next whole hour, which the owner then changes.
    if (choice === 'at') return { kind: 'at', at: typeof at === 'number' ? at : Math.ceil((deps.now() + 1) / HOUR) * HOUR }
    return undefined
  }

  const commandOf = (context: ModuleMethodContext): { commandId?: string } => (context.commandId ? { commandId: context.commandId } : {})

  return {
    'board.get': {
      access: 'read',
      params: fields,
      handler: async (params) => {
        const state = await readBoard()
        const asked = typeof params.filter === 'string' ? params.filter : await remembered()
        const filter = filterKnown(asked, state) ? asked : EVERY
        const keep = Array.isArray(params.keep) ? params.keep.filter((id): id is string => typeof id === 'string').slice(0, KEEP_MAX) : []
        return { ok: true, result: fittedBoard(state, filter, new Set(keep)) }
      },
    },

    'board.remember': {
      access: 'operate',
      params: fields,
      handler: async (params) => {
        const filter = text(params.filter)
        if (!filterKnown(filter, await readBoard())) return refuse('not_found', 'That project is no longer on the board.')
        const stored = await deps.storage.set({ key: FILTER_KEY, value: filter })
        if (!stored.ok) return refuse('storage', `The board could not remember what it shows: ${stored.message}`)
        return { ok: true, result: { filter } }
      },
    },

    'task.get': {
      access: 'read',
      params: fields,
      handler: async (params) => {
        const answer = await owner.run('task.detail', { id: params.id })
        if (!answer.ok) return answer
        return { ok: true, result: detailView(answer.result, await readBoard(), deps.limits.supported()) }
      },
    },

    'task.edit-start': {
      access: 'read',
      params: fields,
      handler: async (params) => {
        const answer = await owner.run('task.detail', { id: params.id })
        if (!answer.ok) return answer
        const edit = editOf(answer.result)
        if (!edit) return refuse('too_long', 'This task’s description is too long to edit on the board. Ask an agent to change it.')
        return { ok: true, result: edit }
      },
    },

    'archive.list': {
      access: 'read',
      params: fields,
      handler: async (params) => {
        const state = await readBoard()
        const filter = typeof params.filter === 'string' && filterKnown(params.filter, state) ? params.filter : EVERY
        return { ok: true, result: archivedView(state, filter) }
      },
    },

    'agents.list': {
      access: 'read',
      params: fields,
      handler: async () => ({ ok: true, result: { agents: await deps.agents() } }),
    },

    'task.add': {
      access: 'operate',
      params: fields,
      handler: (params) =>
        answering(async () => {
          const project = projectFor(params.project, await readBoard())
          const feature = typeof params.feature === 'string' && params.feature ? { feature: params.feature } : {}
          return idOf(await owner.run('task.add', { title: params.title, ...feature }, { project }))
        }),
    },

    'task.move': {
      access: 'operate',
      params: fields,
      handler: async (params) => {
        if (!isLane(params.lane)) return refuse('invalid', 'That lane is not on the board.')
        // Done keeps the newest first, so a place there means nothing.
        const place = params.lane === 'done' ? {} : typeof params.before === 'string' ? { before: params.before } : typeof params.after === 'string' ? { after: params.after } : {}
        const from = isLane(params.from) ? { from: params.from } : {}
        return idOf(await owner.run('task.move', { id: params.id, lane: params.lane, ...place, ...from }, { guard: notArchived }))
      },
    },

    'task.archive': {
      access: 'operate',
      params: fields,
      handler: async (params) => idOf(await owner.run('task.archive', { id: params.id, archived: params.archived })),
    },

    'task.delete': {
      access: 'operate',
      params: fields,
      handler: async (params) => owner.run('task.delete', { id: params.id }),
    },

    'task.send-back': {
      access: 'operate',
      params: fields,
      handler: async (params, context) => {
        // The note goes to the chat that holds the task; a task that no chat holds goes back to Ready, where the board may start one.
        const answer = await owner.run('task.send-back', { id: params.id, note: params.note }, commandOf(context))
        if (!answer.ok) return answer
        return { ok: true, result: { delivered: answer.result.delivered, ...(answer.result.reason ? { reason: answer.result.reason } : {}) } }
      },
    },

    'task.note': {
      access: 'operate',
      params: fields,
      handler: async (params) => idOf(await owner.run('task.note', { id: params.id, text: params.text })),
    },

    'task.link': {
      access: 'operate',
      params: fields,
      handler: async (params) => {
        const url = text(params.url).trim()
        if (!url) return refuse('invalid', 'Paste the address of the link first.')
        const kind = chatTarget(url) ? 'chat' : pullRequestNumber(url) !== null ? 'pull_request' : 'other'
        return idOf(await owner.run('task.link', { id: params.id, kind, url }))
      },
    },

    'task.start': {
      access: 'operate',
      params: fields,
      handler: async (params) => {
        const start = startOf(params.choice, params.at)
        if (start === undefined) return refuse('invalid', 'That start is not one that the board knows.')
        return idOf(await owner.run('task.set-start', { id: params.id, start }))
      },
    },

    'task.agent': {
      access: 'operate',
      params: fields,
      handler: async (params) => {
        const choice = typeof params.cli === 'string' && params.cli ? { cli: params.cli, ...(typeof params.model === 'string' && params.model ? { model: params.model } : {}) } : {}
        return idOf(await owner.run('task.set-agent', { id: params.id, ...choice }))
      },
    },

    'task.edit': {
      access: 'operate',
      params: fields,
      handler: async (params) =>
        idOf(
          await owner.run('task.edit', {
            id: params.id,
            title: text(params.title).trim(),
            body: text(params.body),
            titleWas: params.titleWas,
            bodyMark: params.bodyMark,
          }),
        ),
    },

    'feature.add': {
      access: 'operate',
      params: fields,
      handler: (params) =>
        answering(async () => {
          const project = projectFor(params.project, await readBoard())
          const answer = await owner.run('feature.add', { name: params.name }, { project })
          if (!answer.ok) return answer
          return { ok: true, result: { id: answer.result.id, filter: `f:${answer.result.id}` } }
        }),
    },

    'settings.set': {
      access: 'operate',
      params: fields,
      handler: async (params) => {
        const patch = {
          ...('cli' in params ? { cli: params.cli } : {}),
          ...('model' in params ? { model: params.model } : {}),
          ...('pickUpReady' in params ? { pickUpReady: params.pickUpReady } : {}),
        }
        const answer = await owner.run('settings.set', patch)
        return answer.ok ? { ok: true, result: settingsView(answer.result) } : answer
      },
    },
  }
}

/** The agent runtimes that BuildDog has on this machine, for the door's pickers. */
export async function agentsOf(studio: MainHost): Promise<AgentOption[]> {
  if (!studio.supports('chat-runtimes')) return []
  const runtimes = await studio.listChatRuntimes()
  return runtimes
    .filter((runtime) => runtime.available)
    .map((runtime) => ({ id: runtime.id, label: runtime.label, models: runtime.models.map((model) => ({ id: model.id, label: model.label })) }))
}

/** Tells every open door that the board changed. */
export const signalChanged = (studio: MainHost): void => studio.emit(BOARD_CHANGED)
