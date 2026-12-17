// The states that `builddog-extension check` opens the board's door in, each
// on a worker activated afresh, in the testing kit's headless viewer: an empty
// board, two projects with tasks in every lane and a feature, and a device
// that may only look.

import { defineSurfaceCheck } from '@builddog/extension-sdk/testing'

import { type Feature, featureKey, INDEX_KEY, type Lane, rowOf, type Task, taskKey } from './model'

const MINUTE = 60_000
const APP = '/Users/dev/projects/app'
const SITE = '/Users/dev/projects/site'

/** The board as the worker keeps it: an index of rows, and a key for each task and feature. */
function stored(now = Date.now()): Record<string, unknown> {
  const feature: Feature = { id: 'f1', project: APP, name: 'Sign-in', body: '', archived: false, createdAt: now - 60 * MINUTE, updatedAt: now - 60 * MINUTE }
  const task = (id: string, project: string, title: string, lane: Lane, more: Partial<Task> = {}): Task => ({
    id,
    project,
    title,
    body: '',
    lane,
    order: Number(id.slice(1)),
    links: [],
    log: [],
    archived: false,
    createdAt: now - 50 * MINUTE,
    updatedAt: now - 10 * MINUTE,
    laneSince: now - 10 * MINUTE,
    ...more,
  })
  const tasks = [
    task('t1', APP, 'Refuse an empty name at sign-in', 'triage', { featureId: 'f1' }),
    task('t2', SITE, 'Draw the new header', 'ready', { cli: 'codex' }),
    task('t3', APP, 'Keep the session after a reload', 'in_progress', {
      featureId: 'f1',
      holder: { workspaceId: 'ws-app', agentId: 'agent-1', cliId: 'claude-code', ownChat: true, since: now - 10 * MINUTE },
    }),
    task('t4', SITE, 'Move the footer links', 'in_review', { review: 'The links moved. Check them on a narrow window.' }),
    task('t5', APP, 'Name the error messages plainly', 'done'),
  ]
  return {
    [INDEX_KEY]: { version: 1, nextTask: 6, nextFeature: 2, rows: tasks.map(rowOf), features: [{ id: 'f1', project: APP, name: 'Sign-in', archived: false }] },
    [featureKey('f1')]: feature,
    ...Object.fromEntries(tasks.map((each) => [taskKey(each.id), each])),
  }
}

const workspaces = [
  { id: 'ws-app', name: 'App', folderPath: APP, mode: 'standard' as const },
  { id: 'ws-site', name: 'Site', folderPath: SITE, mode: 'standard' as const },
]

export default defineSurfaceCheck({
  empty: {},
  sample: { workspaces, workspaceId: null, storage: { global: stored() } },
  'looking only': {
    workspaces,
    workspaceId: null,
    invoker: { clientId: 'phone-1', deviceName: 'A phone', grants: ['workspace:read', 'conversation:read', 'extension:read'] },
    storage: { global: stored() },
  },
})
