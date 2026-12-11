// The projects that the server knows, one row for each repository.
//
// BuildDog lists workspaces, open and closed, and several of them may be one
// repository: its main checkout and the worktrees that agents work in. Each
// folder is folded by its git common directory, read from its `.git` entry
// with no process started, so a worktree joins the row of its main checkout.
// A folder that is not the top of a repository is a row of its own.

import { lstat, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

import type { ModuleWorkspaceListEntry, ModuleWorkspaceView } from '@builddog/extension-sdk'

import { MANIFEST_FILENAME, SYSTEM_DIRNAME } from './manifest'

export type KnownProject = {
  /** The repository's main checkout when it is there, else the first known folder of it. */
  root: string
  name: string
}

/** Where a project's design system sits, or null when it holds none. */
export type SystemPlace = { path: string; attached: boolean }

/** The git common directory of a folder that is the top of a repository or a worktree, else null. */
export async function gitCommonDirOf(folder: string): Promise<string | null> {
  const gitPath = join(folder, '.git')
  try {
    const info = await lstat(gitPath)
    if (info.isDirectory()) return gitPath
    if (!info.isFile()) return null
    const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(gitPath, 'utf8'))
    if (!pointer?.[1]) return null
    const gitDir = resolve(folder, pointer[1])
    const common = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => null)
    // A submodule's `.git` file points at a git directory with no `commondir`: it is its own repository.
    return common === null ? gitDir : resolve(gitDir, common.trim())
  } catch {
    return null
  }
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  )
}

/**
 * Fold the workspaces into projects, in the order that BuildDog lists them:
 * the open ones first, then the closed ones, newest first. A folder that is no
 * longer there is left out.
 */
export async function foldProjects(
  workspaces: ReadonlyArray<ModuleWorkspaceView | ModuleWorkspaceListEntry>,
  commonDirOf: (folder: string) => Promise<string | null> = gitCommonDirOf,
): Promise<KnownProject[]> {
  const names = new Map<string, string>()
  const folders: string[] = []
  for (const workspace of workspaces) {
    if (!workspace.folderPath) continue
    const folder = resolve(workspace.folderPath)
    if (names.has(folder)) continue
    names.set(folder, workspace.name)
    folders.push(folder)
  }

  const existing = await Promise.all(folders.map(async (folder) => ((await isFolder(folder)) ? folder : null)))
  const groups = new Map<string, string[]>()
  const order: string[] = []
  const keyed = await Promise.all(
    existing.map(async (folder) => (folder ? { folder, key: (await commonDirOf(folder)) ?? `folder:${folder}` } : null)),
  )
  for (const entry of keyed) {
    if (!entry) continue
    const group = groups.get(entry.key)
    if (group) group.push(entry.folder)
    else {
      groups.set(entry.key, [entry.folder])
      order.push(entry.key)
    }
  }

  const projects: KnownProject[] = []
  for (const key of order) {
    const members = groups.get(key) ?? []
    const first = members[0] as string
    let root = first
    if (!key.startsWith('folder:') && basename(key) === '.git') {
      const main = dirname(key)
      if (members.includes(main) || (await isFolder(main))) root = main
    }
    projects.push({ root, name: names.get(root) ?? basename(root) })
  }
  return projects
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  )
}

/**
 * The design system of a project: `<root>/design-system/` when it holds a
 * manifest, else the root itself when it holds one. Only the manifest's
 * presence is checked here.
 */
export async function systemPlaceOf(root: string): Promise<SystemPlace | null> {
  const attached = join(root, SYSTEM_DIRNAME)
  if (await exists(join(attached, MANIFEST_FILENAME))) return { path: attached, attached: true }
  if (await exists(join(root, MANIFEST_FILENAME))) return { path: root, attached: false }
  return null
}
