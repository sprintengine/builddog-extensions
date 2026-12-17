// Which project a workspace or a call is about, which projects are open, and
// a workspace to start a project's chats in.
//
// The board is one for the machine and holds every project's tasks, and each
// task names its project by the folder of the project's main checkout. A call
// names a workspace (a tool call's metadata carries the calling chat's), and
// BuildDog's workspace context answers that workspace's folder. A chat started
// in a worktree works on the same project as the person's own checkout.
//
// The SDK does not say which project a workspace belongs to, and a worktree's
// workspace may report the worktree's own folder. `projectRootOf` follows a
// worktree's `.git` file to its main checkout, as BuildDog does for its store.
//
// A chat starts in a workspace. The board starts the chats of every project,
// open or not, so for a project that has no workspace open it opens one on the
// project's folder, named as the project's workspace was when it closed.
//
// The board lists a project while it has tasks or features, or while one of its
// workspaces is open, so nothing here is stored.

import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import type { WorkspaceContextService, WorkspaceService } from '@builddog/extension-sdk'

import { OpError } from './errors'

export type Projects = {
  /** The project (the folder of its main checkout) of a workspace. */
  projectFor(workspaceId: string): Promise<string>
  /** The project of a tool call, from its workspace, or the only open project when the call names none. */
  projectForCall(workspaceId: string | undefined): Promise<string>
  /** The projects that have a workspace open now. */
  open(): Promise<string[]>
  /**
   * A workspace of a project to start a chat in: `hint` while it is still
   * open, else an open workspace of the project, else one that the board
   * opens on the project's folder. Null when none can be had now.
   */
  workspaceFor(project: string, hint: string | undefined): Promise<string | null>
}

export type ProjectsOptions = {
  /** How a folder is mapped to its project; tests stand in for git worktrees. */
  projectOf?: (folder: string) => string
  /** Opens a workspace for a project that has none open. Without it, the board waits for one to open. */
  opener?: WorkspaceService
  /** Whether a project's folder is still there to open. */
  exists?: (folder: string) => boolean
  log?: (message: string) => void
  now?: () => number
}

/** How long the board waits before it tries again to open a workspace that it could not open (ms). */
export const OPEN_RETRY_MS = 10 * 60_000

/** The main checkout of the project a folder is in: the folder itself unless it is a git worktree. */
export function projectRootOf(folder: string): string {
  const gitPath = join(folder, '.git')
  try {
    if (!lstatSync(gitPath).isFile()) return folder
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(gitPath, 'utf8'))
    if (!pointer?.[1]) return folder
    const gitDir = resolve(folder, pointer[1])
    const common = resolve(gitDir, readFileSync(join(gitDir, 'commondir'), 'utf8').trim())
    return basename(common) === '.git' ? dirname(common) : common
  } catch {
    return folder
  }
}

export function createProjects(workspaces: WorkspaceContextService | undefined, options: ProjectsOptions = {}): Projects {
  const projectOf = options.projectOf ?? projectRootOf
  const exists = options.exists ?? existsSync
  const log = options.log ?? (() => {})
  const now = options.now ?? Date.now
  const context = (): WorkspaceContextService => {
    if (!workspaces) throw new OpError('unavailable', 'This BuildDog does not tell extensions about its workspaces.')
    return workspaces
  }

  const projectFor = async (workspaceId: string): Promise<string> => {
    const view = await context().get(workspaceId)
    if (!view) {
      throw new OpError('unavailable', 'BuildDog does not know that workspace yet. Try again in a moment.')
    }
    if (!view.folderPath) throw new OpError('not_allowed', 'This workspace has no project folder, so it has no tasks on the board.')
    return projectOf(view.folderPath)
  }

  /** An open workspace of a project: its main checkout's own first, then any worktree of it. */
  const openWorkspaceOf = async (project: string): Promise<string | null> => {
    const open = await context().list()
    const exact = open.find((entry) => entry.folderPath === project)
    return exact?.id ?? open.find((entry) => entry.folderPath && projectOf(entry.folderPath) === project)?.id ?? null
  }

  /** The name that the project's workspace had when it was last open, else its folder's name. */
  const nameFor = async (project: string): Promise<string> => {
    try {
      const all = await context().list({ includeClosed: true })
      const known = all.find((entry) => entry.folderPath && projectOf(entry.folderPath) === project && entry.name)
      if (known) return known.name
    } catch {
      // An older BuildDog has no history of closed workspaces; the folder's name will do.
    }
    return basename(project.replace(/[\\/]+$/, '')) || project
  }

  /** Workspaces that the board is opening now, by project, so that two starts open one. */
  const opening = new Map<string, Promise<string | null>>()
  /** When the board last failed to open a workspace for each project. */
  const failed = new Map<string, number>()

  const openFor = async (project: string): Promise<string | null> => {
    const opener = options.opener
    if (!opener) return null
    const lastFailure = failed.get(project)
    if (lastFailure !== undefined && now() - lastFailure < OPEN_RETRY_MS) return null
    if (!exists(project)) {
      failed.set(project, now())
      log(`Sprint Engine cannot start a chat for a task of ${basename(project)}, because the project's folder is gone.`)
      return null
    }
    let result: Awaited<ReturnType<WorkspaceService['create']>>
    try {
      result = await opener.create({ name: await nameFor(project), folderPath: project })
    } catch (error) {
      result = { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) }
    }
    if (!result.ok) {
      failed.set(project, now())
      log(`Sprint Engine could not open a workspace for ${basename(project)} to start a chat in: ${result.message}`)
      return null
    }
    failed.delete(project)
    return result.workspaceId
  }

  const openProjects = async (): Promise<string[]> => {
    const open = await context().list()
    return [...new Set(open.map((entry) => entry.folderPath).filter((path): path is string => !!path).map(projectOf))]
  }

  return {
    projectFor,
    async projectForCall(workspaceId) {
      if (workspaceId) return projectFor(workspaceId)
      const roots = await openProjects()
      if (roots.length === 1) return roots[0] as string
      throw new OpError(
        'not_allowed',
        'This call does not say which project it is for. Call the tool from a chat in BuildDog, in the project that you mean.',
      )
    },
    open: openProjects,
    async workspaceFor(project, hint) {
      if (hint) {
        const view = await context().get(hint)
        if (view?.folderPath && projectOf(view.folderPath) === project) return hint
      }
      const found = await openWorkspaceOf(project)
      if (found) return found
      let pending = opening.get(project)
      if (!pending) {
        pending = openFor(project).finally(() => opening.delete(project))
        opening.set(project, pending)
      }
      return pending
    },
  }
}
