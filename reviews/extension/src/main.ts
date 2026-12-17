// The worker. BuildDog loads this file in a Node process of its own and calls
// `activate` with a `studio` for this extension.
//
// The worker runs in the background (`background: true` in extension.json),
// because it must hear a reviewer's chat end without calling review_finish.
// An on-demand worker is stopped after five idle minutes and its listeners stop
// with it, and a reviewer can read code for longer than that between reports.

import { execFile } from 'node:child_process'

import { getConversationService, getGitHubService, getModuleStorage, type MainHost, WorkspaceContextToken } from '@builddog/extension-sdk'

import { createPoster } from './github'
import { createDoor, type ReviewsDoor } from './door'
import { createProjects } from './projects'
import { createReviews } from './reviews'
import { createTools } from './tools'
import { isRefName } from './validate'


type WorkerOptions = {
  now?: () => number
  /** How a folder is mapped to its project; tests stand in for git worktrees. */
  projectOf?: (folder: string) => string
  /** The branch that a folder's branches are compared with; tests stand in for git. */
  defaultBase?: (folder: string) => Promise<string | null>
  /** How long a send to a busy chat waits to hear a refusal (ms); tests make it short. */
  sendWait?: number
  /** How long a press waits for a chat to start before it is answered (ms); tests make it short. */
  startBound?: number
}

/**
 * The remote's default branch, such as `origin/main`, as git records it for
 * the folder. Null when git cannot say, and then the reviewer finds the base.
 */
function gitDefaultBase(folder: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', folder, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'], { timeout: 5000 }, (error, stdout) => {
      const name = String(stdout).trim()
      resolve(!error && isRefName(name) ? name : null)
    })
  })
}

export function createWorker(studio: MainHost, options: WorkerOptions = {}) {
  const now = options.now ?? (() => Date.now())
  const storage = getModuleStorage(studio)
  const projects = createProjects(storage, studio.getService(WorkspaceContextToken), options.projectOf)
  const chats = studio.supports('conversations') ? getConversationService(studio) : null
  const defaultBase = options.defaultBase ?? gitDefaultBase
  const gitInfo = (workspaceId: string) => studio.getWorkspaceGitInfo(workspaceId)
  const log = (message: string) => console.warn(message)
  // The door hears every change to a project's reviews. It is made once the reviews are, which it reads.
  let door: ReviewsDoor | null = null

  const reviews = createReviews({
    storage,
    projects,
    chats,
    gitInfo,
    defaultBase,
    now,
    changed: (root) => door?.changed(root),
    log,
    ...(options.sendWait !== undefined ? { sendWait: options.sendWait } : {}),
    ...(options.startBound !== undefined ? { startBound: options.startBound } : {}),
  })

  studio.registerMcpTools(createTools({ reviews, projects }))
  const poster = createPoster({ github: studio.supports('github') ? getGitHubService(studio) : null, reviews, now })
  const workspaceContext = studio.getService(WorkspaceContextToken)
  const workspaces = async () =>
    ((await workspaceContext?.list()) ?? []).filter((each) => each.folderPath).map((each) => ({ id: each.id, name: each.name }))
  door = createDoor({ storage, reviews, projects, poster, gitInfo, defaultBase, workspaces, log })
  // A BuildDog that cannot serve a surface door throws when one is registered, so the worker asks first.
  if (studio.supports('surface-panels')) studio.registerPanels([door.panel])
  // The start form lists the open workspaces, so it follows them as they open and close.
  const heard: Array<{ dispose(): void }> = []
  if (studio.supports('events')) {
    for (const event of ['workspace.created', 'workspace.removed'] as const) heard.push(studio.events.on(event, () => door?.workspacesChanged()))
  }

  // Reviewers that were running when the worker last stopped are found again.
  const resumed = reviews.resume().catch((error: unknown) => console.warn(`Reviews could not find its running reviewers: ${String(error)}`))
  studio.onShutdownBegin(() => {
    for (const each of heard) each.dispose()
    reviews.close()
  })

  return { reviews, projects, door, poster, resumed }
}

export function activate(studio: MainHost): void {
  createWorker(studio)
}
