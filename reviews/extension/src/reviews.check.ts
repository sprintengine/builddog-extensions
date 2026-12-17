// The states that `builddog-extension check` opens the Reviews door in, each
// on a worker activated afresh, in the testing kit's headless viewer: an
// empty server, a project with a review in each state, two projects, no
// workspace open to start a review in, and a device that may only look.

import { defineSurfaceCheck } from '@builddog/extension-sdk/testing'

import { type Finding, type Review, rowOf } from './model'

const MINUTE = 60_000
const APP = '/Users/dev/projects/app'
const SITE = '/Users/dev/projects/site'

/** Three reviews of the app, their times counted back from `now`. */
function sampleReviews(now = Date.now()): Review[] {
  const finding = (id: string, more: Partial<Finding>): Finding => ({
    id,
    by: 'agent-claude',
    file: 'src/login.ts',
    line: 12,
    severity: 'medium',
    title: 'The form submits twice',
    detail: 'The handler is bound on every render, so a second press sends the form again.',
    at: now - 20 * MINUTE,
    state: 'open',
    ...more,
  })
  const base = { workspaceId: 'ws-app', nextFinding: 5 }
  return [
    {
      ...base,
      id: 'r3',
      subject: { kind: 'branch', folder: APP, branch: 'agent/login-form', base: 'origin/main' },
      reviewers: [
        { workspaceId: 'ws-app', agentId: 'agent-claude', cli: 'claude-code', state: 'running', startedAt: now - 5 * MINUTE },
        { workspaceId: 'ws-app', agentId: 'agent-codex', cli: 'codex', state: 'running', startedAt: now - 5 * MINUTE },
      ],
      findings: [],
      state: 'running',
      createdAt: now - 5 * MINUTE,
      updatedAt: now - MINUTE,
    },
    {
      ...base,
      id: 'r2',
      subject: { kind: 'pull_request', url: 'https://github.com/example/app/pull/846', owner: 'example', repo: 'app', number: 846 },
      requester: { workspaceId: 'ws-app', agentId: 'agent-author', ownChat: false },
      reviewers: [
        {
          workspaceId: 'ws-app',
          agentId: 'agent-claude',
          cli: 'claude-code',
          state: 'finished',
          verdict: 'request_changes',
          summary: 'An empty name logs the person in.',
          startedAt: now - 60 * MINUTE,
          endedAt: now - 40 * MINUTE,
        },
        { workspaceId: 'ws-app', agentId: 'agent-codex', cli: 'codex', state: 'unfinished', startedAt: now - 60 * MINUTE, endedAt: now - 45 * MINUTE },
      ],
      findings: [
        finding('f1', {
          severity: 'high',
          title: 'An empty name passes the login check',
          detail: 'The check compares with `==`, and an empty name equals the default user.',
          failure: 'A name of "" with any password logs in as the default user.',
          suggestion: 'Refuse an empty name before the comparison, and compare with `===`.',
        }),
        finding('f2', { sentAt: now - 10 * MINUTE }),
        finding('f3', { severity: 'nit', file: 'src/strings.ts', line: 4, title: 'A typo in the error message', detail: '"Pasword" for "Password".', by: 'agent-codex' }),
        finding('f4', { severity: 'low', file: 'src/a.ts', line: 1, title: 'An unused import', detail: 'Nothing uses `join`.', state: 'dismissed' }),
      ],
      state: 'finished',
      createdAt: now - 60 * MINUTE,
      updatedAt: now - 10 * MINUTE,
    },
    {
      ...base,
      id: 'r1',
      subject: { kind: 'branch', folder: APP, branch: 'agent/empty-lanes', base: 'origin/main' },
      reviewers: [
        { workspaceId: 'ws-app', agentId: 'agent-a', cli: 'claude-code', state: 'finished', verdict: 'approve', summary: 'Nothing wrong.', startedAt: now - 3 * 24 * 60 * MINUTE },
      ],
      findings: [],
      state: 'finished',
      createdAt: now - 3 * 24 * 60 * MINUTE,
      updatedAt: now - 3 * 24 * 60 * MINUTE,
    },
  ]
}

/** A project's store, as the worker keeps it: an index of rows, and a key for each review. */
function stored(reviews: Review[]): Record<string, unknown> {
  return {
    reviews: { version: 1, next: reviews.length + 1, rows: reviews.map(rowOf) },
    ...Object.fromEntries(reviews.map((review) => [`review.${review.id}`, review])),
  }
}

const siteReview = (now = Date.now()): Review => ({
  id: 'r1',
  subject: { kind: 'branch', folder: SITE, branch: 'agent/new-header', base: 'origin/main' },
  workspaceId: 'ws-site',
  reviewers: [{ workspaceId: 'ws-site', agentId: 'agent-s', cli: 'codex', state: 'finished', verdict: 'approve', summary: 'Looks right.', startedAt: now - 30 * MINUTE }],
  findings: [],
  state: 'finished',
  createdAt: now - 30 * MINUTE,
  updatedAt: now - 30 * MINUTE,
  nextFinding: 1,
})

const workspaces = [
  { id: 'ws-app', name: 'App', folderPath: APP, mode: 'standard' as const },
  { id: 'ws-site', name: 'Site', folderPath: SITE, mode: 'standard' as const },
]

export default defineSurfaceCheck({
  empty: {},
  sample: {
    workspaces,
    storage: { global: { projects: { roots: [APP] } }, workspaces: { [APP]: stored(sampleReviews()) } },
  },
  'two projects': {
    workspaces,
    storage: {
      global: { projects: { roots: [APP, SITE] } },
      workspaces: { [APP]: stored(sampleReviews()), [SITE]: stored([siteReview()]) },
    },
  },
  'no workspace': {
    storage: { global: { projects: { roots: [APP] } }, workspaces: { [APP]: stored(sampleReviews()) } },
  },
  'looking only': {
    workspaces,
    invoker: { clientId: 'phone-1', deviceName: 'A phone', grants: ['workspace:read', 'conversation:read', 'extension:read'] },
    storage: { global: { projects: { roots: [APP] } }, workspaces: { [APP]: stored(sampleReviews()) } },
  },
})
