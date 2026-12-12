// Which project a call is about.
//
// Reviews are kept per project. A call names a workspace (the panel passes the
// one that it was opened in, and a tool call's metadata carries the calling
// chat's), and BuildDog's workspace context answers that workspace's folder.
// A chat in a git worktree belongs to the same project as the main checkout,
// so `projectRootOf` follows a worktree's `.git` file to its main checkout, as
// BuildDog does for its own store.
//
// The extension keeps the list of projects that have reviews in its global
// store, so that when it starts it can find the reviewers that were running,
// and so that the panel lists them. A project joins it with its first review,
// not when a workspace of it is only looked at.

import { lstatSync, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

import type { ModuleStorageService, WorkspaceContextService } from '@builddog/extension-sdk'

import { OpError } from './validate'

const PROJECTS_KEY = 'projects'

export type Projects = {
  /** The project folder of a workspace, and the workspace's own folder. It records nothing. */
  of(workspaceId: string): Promise<{ root: string; folder: string }>
  /** Records a project that has a review, so that the worker finds its reviews when it starts. */
  remember(root: string): Promise<void>
  /** Every project that has had a review. */
  all(): Promise<string[]>
}

/** The main checkout of the project that a folder is in: the folder itself unless it is a git worktree. */
function projectRootOf(folder: string): string {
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

export function createProjects(
  storage: ModuleStorageService,
  workspaces: WorkspaceContextService | undefined,
  projectOf: (folder: string) => string = projectRootOf,
): Projects {
  // One read for every caller: two calls side by side must share one set, or
  // the second one's write would drop the first one's project.
  let known: Promise<Set<string>> | null = null

  const load = (): Promise<Set<string>> => {
    known ??= (async () => {
      const result = await storage.get({ key: PROJECTS_KEY })
      if (!result.ok) {
        known = null
        throw new OpError('unavailable', `The list of projects could not be read: ${result.message}`)
      }
      const value = result.found ? (result.value as { roots?: unknown }) : undefined
      const roots = Array.isArray(value?.roots) ? value.roots.filter((root): root is string => typeof root === 'string') : []
      return new Set(roots)
    })()
    return known
  }

  const remember = async (root: string): Promise<void> => {
    const roots = await load()
    if (roots.has(root)) return
    roots.add(root)
    const saved = await storage.set({ key: PROJECTS_KEY, value: { roots: [...roots] } })
    if (!saved.ok) {
      roots.delete(root)
      throw new OpError('unavailable', `The project could not be remembered: ${saved.message}`)
    }
  }

  return {
    async of(workspaceId) {
      if (!workspaces) throw new OpError('unavailable', 'This BuildDog does not tell extensions about its workspaces.')
      const view = await workspaces.get(workspaceId)
      if (!view) throw new OpError('unavailable', 'BuildDog does not know that workspace yet. Try again in a moment.')
      if (!view.folderPath) throw new OpError('not_allowed', 'This workspace has no project folder, so it has no reviews.')
      return { root: projectOf(view.folderPath), folder: view.folderPath }
    },
    remember,
    async all() {
      return [...(await load())]
    },
  }
}
