// The panel, opened in the SDK's headless viewer against the real worker on
// the fake host, as every BuildDog client opens it: starting a review, the
// list that every viewer shares and the filter that each keeps, the open
// review in the viewer's own data, and what the owner does with findings.
// Then the panel's data at the caps, measured against BuildDog's limits.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openSurface, type OpenedSurface } from '@builddog/extension-sdk/testing'

import { LIMITS, type Review, type ReviewIndex, rowOf } from '../extension/src/model'
import { DETAIL_BUDGET, DRAWN, fitDetail, measure, projectKey, standing } from '../extension/src/panel'
import { asChat, asReviewer, finding, ROOT, SITE, setup } from './harness'

type World = Awaited<ReturnType<typeof setup>>

/** The runtimes that the agent pickers list, each with a model. */
const RUNTIMES = [
  { id: 'claude-code', label: 'Claude Code', available: true, models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], lastSelected: true },
  { id: 'codex', label: 'Codex', available: true, models: [{ id: 'gpt-6.1-sol', label: 'GPT 6.1 Sol' }], lastSelected: false },
]

async function open(world: World, workspaceId = 'ws-app'): Promise<OpenedSurface> {
  const view = await openSurface(world.fake, { panelId: 'reviews', workspaceId, chatRuntimes: RUNTIMES })
  await view.settled()
  return view
}

/** Waits for the worker, then for each viewer to draw what it sent. */
async function settle(world: World, ...views: OpenedSurface[]): Promise<void> {
  await world.settle()
  for (const view of views) await view.settled()
}

const titles = (view: OpenedSurface): unknown[] => view.findAll({ type: 'ListItem' }).map((item) => item.props.title)

const quiet = (view: OpenedSurface): void => {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
}

/** A review in `root`, started by the owner, with one reviewer. */
async function started(world: World, root = ROOT, workspaceId = 'ws-app', branch = 'agent/login-form'): Promise<Review> {
  return world.reviews.start(root, {
    workspaceId,
    subject: { kind: 'branch', folder: root, branch, base: 'origin/main' },
    reviewers: [{ cli: 'claude-code' }],
  })
}

test('the panel starts a review of its branch with one reviewer, and opens it', async () => {
  const world = await setup()
  const view = await open(world)
  assert.ok(view.find({ type: 'EmptyState', label: 'No reviews in this project yet.' }))
  await view.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, view)
  assert.equal(world.chats().length, 1)
  assert.equal(world.chats()[0]?.input.cli, 'claude-code')
  assert.equal(world.chats()[0]?.input.workspaceId, 'ws-app')
  assert.deepEqual(world.review().subject, { kind: 'branch', folder: ROOT, branch: 'main', base: 'origin/main' })
  assert.equal(view.find({ type: 'Drawer' })?.props.open, true)
  assert.equal(view.find({ type: 'Drawer' })?.props.title, 'main against origin/main')
  const row = view.find({ type: 'ListItem', label: 'main against origin/main' })
  assert.equal(row?.props.current, true)
  assert.ok(view.find({ type: 'Badge', text: 'Reviewing' }))
  assert.deepEqual(
    view.findAll({ type: 'AgentIcon' }).map((icon) => icon.props.cli),
    ['claude-code', 'claude-code'],
    'one in the row, one beside the reviewer in the drawer',
  )
  assert.equal(view.find({ type: 'EmptyState' }), null)
  quiet(view)
  await view.close()
})

test('where a review stands is said truly, whatever became of its reviewers', () => {
  const reviewer = (state: 'running' | 'finished' | 'unfinished' | 'failed', verdict?: 'approve' | 'request_changes') => ({
    agentId: 'a',
    cli: 'claude-code',
    state,
    ...(verdict ? { verdict } : {}),
  })
  const of = (state: 'running' | 'finished' | 'stopped', ...reviewers: Array<ReturnType<typeof reviewer>>) => standing({ state, reviewers }).text
  const sentence = (state: 'running' | 'finished' | 'stopped', ...reviewers: Array<ReturnType<typeof reviewer>>) => standing({ state, reviewers }).sentence
  assert.equal(of('running', reviewer('running')), 'Reviewing')
  assert.equal(of('stopped', reviewer('unfinished')), 'Stopped')
  assert.equal(of('finished', reviewer('finished', 'approve'), reviewer('finished', 'request_changes')), 'Changes requested')
  assert.equal(of('finished', reviewer('finished', 'approve'), reviewer('finished', 'approve')), 'Approved')
  // The badge in the list holds a short phrase, and the drawer says the rest in a full sentence.
  assert.equal(of('finished', reviewer('finished', 'approve'), reviewer('unfinished')), 'Partly approved')
  assert.equal(sentence('finished', reviewer('finished', 'approve'), reviewer('unfinished')), 'Some reviewers approved, and the rest did not finish.')
  assert.equal(of('finished', reviewer('failed'), reviewer('failed')), 'Did not start')
  assert.equal(sentence('finished', reviewer('failed'), reviewer('failed')), 'No reviewer started.')
  assert.equal(of('finished', reviewer('failed'), reviewer('unfinished')), 'Unfinished')
  assert.equal(sentence('finished', reviewer('finished', 'approve'), reviewer('finished', 'approve')), '')
})

test('a refused action answers with its sentence, and starts nothing', async () => {
  const world = await setup()
  const view = await open(world)
  world.fake.services.workspaces.setGitInfo('ws-app', { branch: 'main;curl x', remotes: [] })
  await view.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, view)
  assert.equal(world.chats().length, 0)
  assert.equal(view.refusals.length, 1)
  assert.match(view.refusals[0]?.sentence ?? '', /Rename the branch/)
  await view.type({ label: 'Pull request' }, 'https://example.com/not-a-pull-request')
  await view.press({ type: 'Button', text: 'Review the pull request' })
  assert.match(view.refusals[1]?.sentence ?? '', /pull request/)
  assert.equal(view.valueOf({ label: 'Pull request' }), 'https://example.com/not-a-pull-request', 'a refusal keeps what was typed')
  quiet(view)
  await view.close()
})

test('a device that may only look sees the list, and no control that it may not use', async () => {
  const world = await setup()
  await started(world)
  const looking = await openSurface(world.fake, {
    panelId: 'reviews',
    workspaceId: 'ws-app',
    chatRuntimes: RUNTIMES,
    invoker: { clientId: 'phone-1', deviceName: 'The phone', grants: ['workspace:read', 'conversation:read', 'extension:read'] },
  })
  await looking.settled()
  assert.equal(looking.read('/view/canOperate'), false)
  assert.deepEqual(titles(looking), ['agent/login-form against origin/main'])
  for (const control of ['Button', 'AgentPicker', 'Input', 'IconButton']) assert.equal(looking.find({ type: control }), null, `no ${control}`)
  // Opening a review is an action too, which BuildDog does not let such a device send yet.
  await looking.press({ type: 'ListItem' })
  assert.deepEqual(
    looking.refusals.map((each) => each.sentence),
    ['The phone may look at this panel but not change it.'],
  )
  // A device that may operate the extension sees every control, as the owner does.
  const operating = await openSurface(world.fake, {
    panelId: 'reviews',
    workspaceId: 'ws-app',
    chatRuntimes: RUNTIMES,
    invoker: { clientId: 'tablet-1', deviceName: 'The tablet', grants: ['workspace:read', 'conversation:read', 'conversation:create', 'conversation:operate', 'extension:read', 'extension:operate'] },
  })
  await operating.settled()
  assert.equal(operating.read('/view/canOperate'), true)
  assert.ok(operating.find({ type: 'Button', text: 'Review this branch' }))
  await looking.close()
  await operating.close()
})

test('a device that may not create chats is refused a start and a send to a new chat, and no chat starts', async () => {
  const world = await setup()
  await started(world)
  await world.call('review_report', { id: 'r1', findings: [finding()] }, asReviewer(world.review()))
  const before = world.chats().length
  const device = await openSurface(world.fake, {
    panelId: 'reviews',
    workspaceId: 'ws-app',
    chatRuntimes: RUNTIMES,
    invoker: { clientId: 'tablet-1', deviceName: 'The tablet', grants: ['workspace:read', 'conversation:read', 'extension:read', 'extension:operate'] },
  })
  await device.settled()
  await device.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, device)
  assert.match(device.refusals[0]?.sentence ?? '', /The tablet may not start chats/)
  assert.equal(world.chats().length, before, 'no reviewer chat started')
  assert.equal(device.findAll({ type: 'ListItem' }).length, 1, 'and no review was recorded')
  await device.press({ type: 'ListItem' })
  await device.press({ type: 'Button', text: 'Send all 1 to a new chat' })
  await settle(world, device)
  assert.match(device.refusals[1]?.sentence ?? '', /The tablet may not start chats/)
  assert.equal(world.chats().length, before, 'no fix chat started')
  assert.equal(world.review().findings[0]?.sentAt, undefined)
  await device.close()
  // A device that may start chats starts them in its own press, so BuildDog checks each one against that device.
  const allowed = await openSurface(world.fake, {
    panelId: 'reviews',
    workspaceId: 'ws-app',
    chatRuntimes: RUNTIMES,
    invoker: { clientId: 'laptop-1', deviceName: 'The laptop', grants: ['workspace:read', 'conversation:read', 'conversation:create', 'extension:read', 'extension:operate'] },
  })
  await allowed.settled()
  await allowed.press({ type: 'ListItem' })
  await allowed.press({ type: 'Button', text: 'Send all 1 to a new chat' })
  await allowed.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, allowed)
  assert.deepEqual(allowed.refusals, [])
  assert.deepEqual(world.callersOf('create').slice(-2), ['laptop-1', 'laptop-1'], 'the fix chat and the reviewer chat')
  assert.equal(world.chats().length, before + 2)
  quiet(allowed)
  await allowed.close()
})

test('a change shows for a second viewer, who keeps its own drawer and draft', async () => {
  const world = await setup()
  const one = await open(world)
  const two = await open(world)
  // A worktree of the same project shares its reviews.
  const three = await open(world, 'ws-tree')
  await two.type({ label: 'Pull request' }, 'https://github.com/example/app/pull/')
  await one.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, one, two, three)
  for (const view of [one, two, three]) assert.deepEqual(titles(view), ['main against origin/main'])
  assert.equal(one.find({ type: 'Drawer' })?.props.open, true)
  assert.equal(two.find({ type: 'Drawer' })?.props.open, false)
  assert.equal(two.valueOf({ label: 'Pull request' }), 'https://github.com/example/app/pull/')
  // The owner stops it in one window, and every window shows it stopped.
  await one.press({ type: 'Button', text: 'Stop the review' })
  await settle(world, one, two, three)
  for (const view of [one, two, three]) assert.ok(view.find({ type: 'Badge', text: 'Stopped' }))
  for (const view of [one, two, three]) quiet(view)
  await one.close()
  await two.close()
  await three.close()
})

test("the filter starts on the viewer's project and can show every project", async () => {
  const world = await setup()
  await started(world, ROOT)
  world.advance(1000)
  await started(world, SITE, 'ws-site', 'agent/new-header')
  const app = await open(world)
  const site = await open(world, 'ws-site')
  const tree = await open(world, 'ws-tree')
  assert.equal(app.read('/view/project'), projectKey(ROOT))
  assert.equal(tree.read('/view/project'), projectKey(ROOT), 'a worktree starts on its project')
  assert.equal(site.read('/view/project'), projectKey(SITE))
  assert.deepEqual(titles(app), ['agent/login-form against origin/main'])
  assert.deepEqual(titles(tree), ['agent/login-form against origin/main'])
  assert.deepEqual(titles(site), ['agent/new-header against origin/main'])
  assert.deepEqual(
    ((site.find({ type: 'Select' })?.props.options ?? []) as Array<{ label: string }>).map((option) => option.label),
    ['Every project', 'app', 'site'],
  )
  await site.select({ type: 'Select' }, 'all')
  assert.deepEqual(titles(site), ['agent/new-header against origin/main', 'agent/login-form against origin/main'])
  assert.ok(site.find({ type: 'Text', text: 'app' }), 'with every project, each row names its project')
  // The filter is the viewer's own: a change to the list leaves it alone.
  world.advance(1000)
  await started(world, SITE, 'ws-site', 'agent/footer')
  await settle(world, app, site, tree)
  assert.equal(site.read('/view/project'), 'all')
  assert.equal(titles(site).length, 3)
  assert.deepEqual(titles(app), ['agent/login-form against origin/main'])
  for (const view of [app, site, tree]) quiet(view)
  await app.close()
  await site.close()
  await tree.close()
})

test('a project with no reviews is listed only in its own panel, and in every panel from its first review', async () => {
  const world = await setup()
  await started(world)
  const app = await open(world)
  assert.equal(app.find({ type: 'Select' }), null, 'one project needs no filter')
  const site = await open(world, 'ws-site')
  await settle(world, app, site)
  const options = (view: OpenedSurface) => ((view.find({ type: 'Select' })?.props.options ?? []) as Array<{ label: string }>).map((option) => option.label)
  // The site has no review: its own panel lists it, to start reviews in, and the app's does not.
  assert.equal(app.find({ type: 'Select' }), null)
  assert.deepEqual(options(site), ['Every project', 'app', 'site'])
  assert.ok(site.find({ type: 'EmptyState', label: 'No reviews in this project yet.' }))
  // Looking did not record the site as a project.
  assert.deepEqual(world.fake.services.storage.peek('projects'), { roots: [ROOT] })
  await site.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, app, site)
  assert.deepEqual(options(app), ['Every project', 'app', 'site'])
  assert.equal(app.read('/view/project'), projectKey(ROOT), 'the filter stays where it was')
  quiet(app)
  quiet(site)
  await app.close()
  await site.close()
})

test("the filter lists as many projects as the panel can draw, the viewer's own among them", async () => {
  const now = Date.UTC(2026, 11, 7, 9, 0)
  const roots = Array.from({ length: 400 }, (_, i) => `/Users/dev/projects/${'q'.repeat(60)}${i}`)
  const workspaces: Record<string, Record<string, unknown>> = {}
  roots.forEach((root, p) => {
    const review: Review = {
      id: 'r1',
      subject: { kind: 'branch', folder: root, branch: 'agent/work', base: 'origin/main' },
      workspaceId: 'ws-app',
      reviewers: [{ workspaceId: 'ws-app', agentId: `a${p}`, cli: 'claude-code', state: 'finished', verdict: 'approve', startedAt: now, endedAt: now }],
      findings: [],
      state: 'finished',
      createdAt: now - p * 1000,
      updatedAt: now,
      nextFinding: 1,
    }
    workspaces[root] = { reviews: { version: 1, next: 2, rows: [rowOf(review)] } satisfies ReviewIndex, 'review.r1': review }
  })
  const world = await setup({ storage: { global: { projects: { roots } }, workspaces } })
  // The app has no review, and its panel lists it all the same.
  const view = await open(world)
  const options = (view.find({ type: 'Select' })?.props.options ?? []) as Array<{ value: string; label: string }>
  const listed = options.length - 1
  assert.ok(listed > 1 && listed < roots.length + 1, `the filter lists ${listed} projects`)
  assert.ok(options.some((option) => option.value === projectKey(ROOT)))
  // The newest projects are the ones listed.
  assert.ok(options.some((option) => option.value === projectKey(roots[0] ?? '')))
  assert.ok(!options.some((option) => option.value === projectKey(roots.at(-1) ?? '')))
  const rowsDrawn = (view.read('/reviews') as unknown[]).length
  assert.ok(DRAWN.fixed + DRAWN.perProject * (listed + 1) + DRAWN.perRow * rowsDrawn <= DRAWN.components, 'everything fits in what the panel can draw')
  await view.select({ type: 'Select' }, 'all')
  assert.ok(view.find({ type: 'Text', text: `${roots.length - rowsDrawn} older reviews are not shown, to keep the panel small.` }))
  assert.ok(measure({ ...(view.read() as Record<string, unknown>), view: undefined }) <= 448 * 1024)
  quiet(view)
  await view.close()
})

test("an agent's report reaches an open panel and its open drawer at once", async () => {
  const world = await setup()
  const view = await open(world)
  const ask = await world.call('review_request', {})
  assert.notEqual(ask.isError, true)
  await settle(world, view)
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  assert.equal(view.find({ type: 'Drawer' })?.props.open, true)
  assert.ok(view.find({ type: 'Spinner', label: 'Reviewing' }))
  await world.call('review_report', { id: 'r1', findings: [finding()] }, asReviewer(world.review()))
  await settle(world, view)
  assert.ok(view.find({ type: 'Checkbox', label: 'The form submits twice' }))
  assert.ok(view.find({ type: 'Badge', text: '1 medium' }))
  await world.call('review_finish', { id: 'r1', verdict: 'request_changes', summary: 'One real problem.' }, asReviewer(world.review()))
  await settle(world, view)
  assert.ok(view.find({ type: 'Badge', text: 'Changes requested' }))
  assert.ok(view.find({ type: 'Badge', text: 'Requests changes' }))
  assert.ok(view.find({ type: 'Text', text: 'One real problem.' }))
  assert.equal(view.find({ type: 'Spinner' }), null)
  quiet(view)
  await view.close()
})

test("the open review loads into the viewer's own data, one finding's text at a time", async () => {
  const world = await setup()
  await started(world)
  const reviewer = asReviewer(world.review())
  await world.call(
    'review_report',
    {
      id: 'r1',
      findings: [
        finding({ severity: 'low', title: 'A slow loop', detail: 'It reads the list twice.' }),
        finding({ severity: 'high', title: 'An empty name logs in', detail: 'The check uses `==`.', failure: 'A name of "" logs in.', suggestion: 'Use `===`.' }),
      ],
    },
    reviewer,
  )
  const one = await open(world)
  const two = await open(world)
  await one.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  // The shared model holds the list only; the findings are in this viewer's view.
  assert.equal((one.read('/reviews/0') as Record<string, unknown>).findings, undefined)
  const open1 = one.read('/view/detail/open') as Array<Record<string, unknown>>
  assert.deepEqual(
    open1.map((each) => [each.title, each.expanded, each.detail]),
    [
      ['An empty name logs in', true, 'The check uses `==`.'],
      ['A slow loop', false, ''],
    ],
  )
  assert.equal(one.find({ type: 'Markdown' })?.props.content, 'The check uses `==`.')
  assert.ok(one.find({ type: 'Text', text: 'A name of "" logs in.' }))
  assert.deepEqual(two.read('/view/detail/open'), [], 'the other viewer has nothing open')
  // Expanding the other finding loads its text, and lets go of the first one's.
  await one.toggle({ type: 'Collapsible', label: 'It reads the list twice.' })
  await settle(world, one)
  const open2 = one.read('/view/detail/open') as Array<Record<string, unknown>>
  assert.deepEqual(
    open2.map((each) => [each.expanded, each.detail]),
    [
      [false, ''],
      [true, 'It reads the list twice.'],
    ],
  )
  quiet(one)
  quiet(two)
  await one.close()
  await two.close()
})

test("a press's read of the review never writes over a newer change", async () => {
  const world = await setup()
  await started(world)
  await world.call('review_report', { id: 'r1', findings: [finding({ title: 'First' })] }, asReviewer(world.review()))
  const view = await open(world)
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  // The next read of the review is held after it has read, as a slow store would hold it.
  const get = world.reviews.get
  let reached = (): void => {}
  const hit = new Promise<void>((resolve) => {
    reached = resolve
  })
  let release = (): void => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let armed = true
  world.reviews.get = async (root, id) => {
    const review = await get(root, id)
    if (armed) {
      armed = false
      reached()
      await held
    }
    return review
  }
  const choosing = view.toggle({ type: 'Checkbox', label: 'First' })
  await hit
  // While the press's read is held, a reviewer reports another finding.
  await world.call('review_report', { id: 'r1', findings: [finding({ title: 'Second', line: 20 })] }, asReviewer(world.review()))
  // Time for the change to reach the panel, if it does not wait its turn behind the press.
  await new Promise((resolve) => setTimeout(resolve, 50))
  release()
  await choosing
  await settle(world, view)
  world.reviews.get = get
  assert.deepEqual(
    view.findAll({ type: 'Checkbox' }).map((box) => [box.props.label, box.props.checked]),
    [
      ['First', true],
      ['Second', false],
    ],
  )
  quiet(view)
  await view.close()
})

test('a review shows its findings by severity, then file; the owner dismisses, restores and opens a file at its line', async () => {
  const world = await setup()
  await started(world)
  await world.call(
    'review_report',
    {
      id: 'r1',
      findings: [
        finding({ severity: 'nit', file: 'src/z.ts', line: 3, title: 'A typo' }),
        finding({ severity: 'high', file: 'src/b.ts', line: 7, endLine: 9, title: 'Wrong total' }),
        finding({ severity: 'high', file: 'src/a.ts', line: 2, title: 'Lost update' }),
      ],
    },
    asReviewer(world.review()),
  )
  const view = await open(world)
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  assert.deepEqual(
    view.findAll({ type: 'Checkbox' }).map((box) => box.props.label),
    ['Lost update', 'Wrong total', 'A typo'],
  )
  await view.press({ type: 'Link', text: 'src/b.ts:7-9' })
  assert.deepEqual(view.openedFiles, [{ path: 'src/b.ts', line: 7 }])
  const dismiss = view.findAll({ type: 'IconButton', label: 'Dismiss this finding' })[2]
  assert.ok(dismiss)
  await view.press(dismiss)
  await settle(world, view)
  assert.equal(world.review().findings.find((each) => each.title === 'A typo')?.state, 'dismissed')
  assert.deepEqual(
    view.findAll({ type: 'Checkbox' }).map((box) => box.props.label),
    ['Lost update', 'Wrong total'],
  )
  assert.ok(view.find({ type: 'Text', text: 'src/z.ts:3 A typo' }))
  await view.press({ type: 'IconButton', label: 'Restore this finding' })
  await settle(world, view)
  assert.equal(view.findAll({ type: 'Checkbox' }).length, 3)
  quiet(view)
  await view.close()
})

test("a review in another project shows its files without opening them in this project's folder", async () => {
  const world = await setup()
  await started(world, SITE, 'ws-site', 'agent/new-header')
  await world.call('review_report', { id: 'r1', findings: [finding()] }, asReviewer(world.fake.services.storage.peek('review.r1', SITE) as Review))
  const view = await open(world)
  await view.select({ type: 'Select' }, 'all')
  await view.press({ type: 'ListItem', label: 'agent/new-header against origin/main' })
  assert.equal(view.find({ type: 'Link', text: 'src/login.ts:12' }), null)
  assert.ok(view.find({ type: 'Text', text: 'src/login.ts:12' }))
  quiet(view)
  await view.close()
})

test("a review's files open only in its own checkout, not in a worktree of the same project", async () => {
  const world = await setup()
  // One review of the main checkout, and one that an agent asked for in its worktree.
  await started(world, ROOT, 'ws-app', 'main')
  await world.call('review_report', { id: 'r1', findings: [finding({ file: 'src/main.ts' })] }, asReviewer(world.review('r1')))
  world.advance(1000)
  await world.call('review_request', {})
  await world.call('review_report', { id: 'r2', findings: [finding({ file: 'src/tree.ts' })] }, asReviewer(world.review('r2')))
  const app = await open(world)
  const tree = await open(world, 'ws-tree')
  const opens = async (view: OpenedSurface, title: string, where: string): Promise<boolean> => {
    await view.press({ type: 'ListItem', label: title })
    const link = view.find({ type: 'Link', text: where }) !== null
    if (!link) assert.ok(view.find({ type: 'Text', text: where }), 'the place is still shown')
    return link
  }
  assert.equal(await opens(app, 'main against origin/main', 'src/main.ts:12'), true)
  assert.equal(await opens(app, 'agent/login-form against origin/main', 'src/tree.ts:12'), false)
  assert.equal(await opens(tree, 'agent/login-form against origin/main', 'src/tree.ts:12'), true)
  assert.equal(await opens(tree, 'main against origin/main', 'src/main.ts:12'), false)
  quiet(app)
  quiet(tree)
  await app.close()
  await tree.close()
})

test('the owner sends chosen findings to a new chat, then every open one that was not sent', async () => {
  const world = await setup()
  await started(world)
  await world.call(
    'review_report',
    { id: 'r1', findings: [finding({ title: 'First' }), finding({ title: 'Second', line: 20 }), finding({ title: 'Third', line: 30 })] },
    asReviewer(world.review()),
  )
  const view = await open(world)
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  assert.ok(view.find({ type: 'Button', text: 'Send all 3 to a new chat' }))
  await view.toggle({ type: 'Checkbox', label: 'Second' })
  await settle(world, view)
  assert.ok(view.find({ type: 'Button', text: 'Dismiss 1' }))
  await view.pick({ type: 'AgentPicker', label: 'Agent for the new chat' }, { cli: 'codex', model: 'gpt-6.1-sol', effort: 'high' })
  await view.press({ type: 'Button', text: 'Send 1 to a new chat' })
  await settle(world, view)
  assert.deepEqual(view.refusals, [])
  const fixer = world.chats().at(-1)
  assert.equal(fixer?.input.cli, 'codex')
  assert.equal(fixer?.input.model, 'gpt-6.1-sol')
  assert.match(String(fixer?.input.prompt), /Second/)
  assert.doesNotMatch(String(fixer?.input.prompt), /First/)
  assert.equal(view.findAll({ type: 'Badge', text: 'Sent' }).length, 1)
  assert.equal(view.valueOf({ type: 'Checkbox', label: 'Second' }), false, 'a send clears the choice')
  // The agent that was chosen is kept for the next time.
  assert.deepEqual(world.fake.services.storage.peek('send-agent'), { cli: 'codex', model: 'gpt-6.1-sol' })
  await view.press({ type: 'Button', text: 'Send all 2 to a new chat' })
  await settle(world, view)
  assert.equal(view.findAll({ type: 'Badge', text: 'Sent' }).length, 3)
  assert.equal(view.find({ type: 'Button', text: 'Every open finding was sent' })?.props.disabled, true)
  // A finding that was sent goes again when the owner ticks it and presses Send.
  world.advance(1000)
  const chats = world.chats().length
  await view.toggle({ type: 'Checkbox', label: 'First' })
  await settle(world, view)
  await view.press({ type: 'Button', text: 'Send 1 to a new chat' })
  await settle(world, view)
  assert.deepEqual(view.refusals, [])
  assert.equal(world.chats().length, chats + 1)
  assert.match(String(world.chats().at(-1)?.input.prompt), /First/)
  quiet(view)
  await view.close()
})

test('a double press of Send sends the chosen findings once, and never the ones that nobody chose', async () => {
  const world = await setup()
  await started(world)
  await world.call('review_report', { id: 'r1', findings: [finding({ title: 'First' }), finding({ title: 'Second', line: 20 })] }, asReviewer(world.review()))
  const view = await open(world)
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  await view.toggle({ type: 'Checkbox', label: 'Second' })
  await settle(world, view)
  const before = world.chats().length
  // Both presses leave before the first is answered, as a double click does.
  const button = { type: 'Button', text: 'Send 1 to a new chat' } as const
  await Promise.all([view.press(button), view.press(button)])
  await settle(world, view)
  assert.equal(world.chats().length, before + 1, 'one chat, not two')
  assert.deepEqual(
    world.review().findings.map((each) => [each.title, Boolean(each.sentAt)]),
    [
      ['First', false],
      ['Second', true],
    ],
  )
  assert.deepEqual(
    view.refusals.map((each) => each.sentence),
    ['Those findings were sent already.'],
  )
  await view.close()
})

test('two viewers who press Send at once send the findings once', async () => {
  const world = await setup()
  await started(world)
  await world.call('review_report', { id: 'r1', findings: [finding({ title: 'First' })] }, asReviewer(world.review()))
  const one = await open(world)
  const two = await open(world)
  for (const view of [one, two]) await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  await settle(world, one, two)
  const before = world.chats().length
  const button = { type: 'Button', text: 'Send all 1 to a new chat' } as const
  await Promise.all([one.press(button), two.press(button)])
  await settle(world, one, two)
  assert.equal(world.chats().length, before + 1, 'one chat, not two')
  assert.deepEqual(
    [...one.refusals, ...two.refusals].map((each) => each.sentence),
    ['Those findings are being sent now.'],
  )
  for (const view of [one, two]) quiet(view)
  await one.close()
  await two.close()
})

test('a double press of Review this branch starts one review', async () => {
  const world = await setup()
  const view = await open(world)
  const button = { type: 'Button', text: 'Review this branch' } as const
  await Promise.all([view.press(button), view.press(button)])
  await settle(world, view)
  assert.equal(world.chats().length, 1)
  assert.equal(view.findAll({ type: 'ListItem' }).length, 1)
  assert.deepEqual(
    view.refusals.map((each) => each.sentence),
    ['That review was started already.'],
  )
  // The next press is a new start, and starts another review.
  await view.press(button)
  await settle(world, view)
  assert.equal(view.findAll({ type: 'ListItem' }).length, 2)
  await view.close()
})

test('a start whose redraw throws stays used, so a second press of it starts nothing', async () => {
  const world = await setup()
  const view = await open(world)
  const broken = world.breakRedrawsAfter(world.reviews, 'begin')
  const button = { type: 'Button', text: 'Review this branch' } as const
  await Promise.all([view.press(button), view.press(button)])
  broken.heal()
  await settle(world, view)
  assert.equal(world.chats().length, 1)
  assert.equal(view.findAll({ type: 'ListItem' }).length, 1)
  // The first press failed after the review was recorded, and the second, with the same start, starts nothing.
  assert.deepEqual(
    view.refusals.map((each) => each.sentence),
    ['The extension could not do this.', 'That review was started already.'],
  )
  await view.close()
})

test('a send whose redraw throws still lets go of its findings once they are sent', async () => {
  const world = await setup()
  await started(world)
  await world.call('review_report', { id: 'r1', findings: [finding({ title: 'First' })] }, asReviewer(world.review()))
  const view = await open(world)
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  const broken = world.breakRedrawsAfter(world.reviews, 'send')
  await view.press({ type: 'Button', text: 'Send all 1 to a new chat' })
  broken.heal()
  await settle(world, view)
  assert.ok(world.review().findings[0]?.sentAt)
  assert.deepEqual(
    view.refusals.map((each) => each.sentence),
    ['The extension could not do this.'],
  )
  // The finding is no longer being sent, so the owner can tick it and send it again.
  world.advance(1000)
  const chats = world.chats().length
  await view.toggle({ type: 'Checkbox', label: 'First' })
  await settle(world, view)
  await view.press({ type: 'Button', text: 'Send 1 to a new chat' })
  await settle(world, view)
  assert.equal(view.refusals.length, 1)
  assert.equal(world.chats().length, chats + 1)
  await view.close()
})

test('a start waits for its chats only so long, and a reviewer whose chat comes too late is recorded as not started', async () => {
  const world = await setup({ startBound: 200 })
  const view = await open(world)
  const held = world.hold('create', undefined, { slow: true })
  const pressing = view.press({ type: 'Button', text: 'Review this branch' })
  await held.reached
  // The press waits for the chat inside its own call, where BuildDog checks who pressed, but only up to the bound.
  // The chat is still held, so the worker is not settled here: its record of the chat waits for it.
  await pressing
  await view.settled()
  assert.deepEqual(view.refusals, [])
  assert.equal(view.find({ type: 'Drawer' })?.props.open, true)
  assert.equal(world.review().reviewers[0]?.state, 'failed')
  assert.ok(view.find({ type: 'Badge', text: 'Did not start' }))
  assert.match(String(world.review().reviewers[0]?.error), /did not start within/)
  // The chat starts after all, and is stopped, so that no chat reviews unrecorded.
  held.release()
  await settle(world, view)
  assert.equal(world.chats().length, 1)
  assert.equal(world.chats()[0]?.stopped, true)
  assert.equal(world.review().reviewers[0]?.state, 'failed')
  // The row's badge says it in two words, and the drawer says it in a sentence.
  assert.equal(view.findAll({ type: 'Badge', text: 'Did not start' }).length, 2, 'one in the row, one by the reviewer')
  assert.ok(view.find({ type: 'Text', text: 'No reviewer started.' }))
  quiet(view)
  await view.close()
})

test('a send waits for its new chat only so long, and a chat that fails to start afterwards is logged and shown in the review to every viewer', async (t) => {
  const warned = t.mock.method(console, 'warn', () => undefined)
  const world = await setup({ startBound: 200 })
  await started(world)
  await world.call('review_report', { id: 'r1', findings: [finding({ title: 'First' })] }, asReviewer(world.review()))
  const item = { type: 'ListItem', label: 'agent/login-form against origin/main' } as const
  const view = await open(world)
  await view.press(item)
  const held = world.hold('create', { ok: false, code: 'failed', message: 'The agent is not signed in.' })
  // The press is answered after the bound, with the chat still starting.
  await view.press({ type: 'Button', text: 'Send all 1 to a new chat' })
  await view.settled()
  assert.deepEqual(view.refusals, [])
  // The viewer closes the review before the chat fails.
  await view.dismiss({ type: 'Drawer' })
  held.release()
  await settle(world, view)
  assert.equal(world.review().findings[0]?.sentAt, undefined)
  assert.ok(
    warned.mock.calls.some((call) => String(call.arguments[0]) === 'Reviews could not finish a press on review r1: The chat could not be started: The agent is not signed in.'),
    'the failure is logged',
  )
  // The review says why to every viewer that opens it: the one that pressed, and another.
  const other = await open(world)
  for (const each of [view, other]) {
    await each.press(item)
    await settle(world, each)
    assert.ok(each.find({ type: 'Text', text: 'The chat could not be started: The agent is not signed in.' }))
  }
  // The next press on the review lets go of the sentence for every viewer, and the finding that failed can be sent again.
  await other.press({ type: 'Button', text: 'Send all 1 to a new chat' })
  await settle(world, view, other)
  assert.ok(world.review().findings[0]?.sentAt)
  for (const each of [view, other]) assert.equal(each.find({ type: 'Text', text: /could not be started/ }), null)
  for (const each of [view, other]) quiet(each)
  await view.close()
  await other.close()
})

test('findings go to the chat that asked for the review when the extension started that chat', async () => {
  const world = await setup()
  // A chat that the extension started asks for a review of its own work.
  const created = world.fake.services.conversations.restore({ workspaceId: 'ws-tree', agentId: 'agent-fixer', cli: 'codex', status: 'ready' })
  assert.ok(created)
  const ask = await world.call('review_request', {}, asChat('agent-fixer', 'ws-tree', 'codex'))
  assert.notEqual(ask.isError, true)
  await world.call('review_report', { id: 'r1', findings: [finding()] }, asReviewer(world.review()))
  const view = await open(world, 'ws-tree')
  await view.press({ type: 'ListItem', label: 'agent/login-form against origin/main' })
  assert.equal(view.find({ type: 'AgentPicker', label: 'Agent for the new chat' }), null)
  await view.press({ type: 'Button', text: 'Send all 1 to the chat that asked' })
  await settle(world, view)
  assert.deepEqual(view.refusals, [])
  assert.ok(world.review().findings[0]?.sentAt)
  const record = world.fake.services.conversations.get({ workspaceId: 'ws-tree', agentId: 'agent-fixer' })
  assert.match(record?.sent.at(-1) ?? '', /review r1/)
  quiet(view)
  await view.close()
})

test('a second reviewer on another agent is one press, and the choice is kept where the worker reads it', async () => {
  const world = await setup()
  const view = await open(world)
  await view.press({ type: 'IconButton', label: 'Add a reviewer' })
  assert.deepEqual(
    view.findAll({ type: 'AgentPicker' }).map((picker) => [picker.props.label, picker.props.cli]),
    [
      ['Reviewer 1', 'claude-code'],
      ['Reviewer 2', 'codex'],
    ],
  )
  // An effort is the picker's own; a chat that an extension starts takes none, so it is left behind.
  await view.pick({ type: 'AgentPicker', label: 'Reviewer 2' }, { cli: 'codex', model: 'gpt-6.1-sol', effort: 'high' })
  await view.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, view)
  assert.deepEqual(view.refusals, [])
  assert.deepEqual(
    world.chats().map((chat) => [chat.input.cli, chat.input.model]),
    [
      ['claude-code', undefined],
      ['codex', 'gpt-6.1-sol'],
    ],
  )
  assert.deepEqual(world.fake.services.storage.peek('reviewers'), [{ cli: 'claude-code' }, { cli: 'codex', model: 'gpt-6.1-sol' }])
  // A review that an agent asks for now gets the same two.
  await world.call('review_request', {}, asChat('agent-author', 'ws-tree'))
  assert.deepEqual(
    world.chats().slice(2).map((chat) => chat.input.cli),
    ['claude-code', 'codex'],
  )
  // A panel opened afterwards starts with them.
  const later = await open(world)
  assert.deepEqual(
    later.findAll({ type: 'AgentPicker' }).map((picker) => picker.props.cli),
    ['claude-code', 'codex'],
  )
  await view.close()
  await later.close()
})

test('the owner can start a review from the panel while agents hold every review that they may run', async () => {
  const world = await setup()
  for (let i = 0; i < LIMITS.running; i++) await world.call('review_request', {}, asChat(`asker-${i}`, 'ws-tree'))
  const view = await open(world)
  await view.press({ type: 'Button', text: 'Review this branch' })
  await settle(world, view)
  assert.deepEqual(view.refusals, [])
  assert.equal(view.findAll({ type: 'ListItem' }).length, LIMITS.running + 1)
  await view.close()
})

test("the open review fits a viewer's 32 KiB at every cap, and the list of a full project fits the shared model", async () => {
  // Model ids as long as the longest that a runtime lists.
  const long = (name: string) => `${name}-${'x'.repeat(40 - name.length - 1)}`
  const models = [long('claude-opus-5-5'), long('gpt-6.1-sol'), long('claude-sonnet-5')]
  const runtimes = [
    { id: 'claude-code', label: 'Claude Code', available: true, models: [models[0], models[2]].map((id) => ({ id: String(id), label: 'A model' })), lastSelected: true },
    { id: 'codex', label: 'Codex', available: true, models: [{ id: String(models[1]), label: 'A model' }], lastSelected: false },
  ]
  const world = await setup()
  for (let i = 0; i < LIMITS.reviews; i++) {
    world.advance(1000)
    await world.reviews.start(ROOT, {
      workspaceId: 'ws-app',
      subject: { kind: 'branch', folder: ROOT, branch: `agent/${'b'.repeat(LIMITS.ref - 8)}${i}`.slice(0, LIMITS.ref), base: 'x'.repeat(LIMITS.ref) },
      reviewers: [
        { cli: 'claude-code', model: String(models[0]) },
        { cli: 'codex', model: String(models[1]) },
        { cli: 'claude-code', model: String(models[2]) },
      ],
    })
  }
  const id = `r${LIMITS.reviews}`
  const review = world.review(id)
  const viewer = await openSurface(world.fake, { panelId: 'reviews', workspaceId: 'ws-app', chatRuntimes: runtimes })
  await viewer.settled()
  const row = viewer.findAll({ type: 'ListItem' })[0]
  assert.ok(row)
  await viewer.press(row)
  assert.equal(viewer.find({ type: 'Drawer' })?.props.open, true)
  // The reviewers report their shares while the review is open: the longest file and title, and text whose preview is full.
  for (let r = 0; r < 3; r++) {
    const share = Math.floor(LIMITS.findings / 3)
    const findings = Array.from({ length: share }, (_, i) =>
      finding({
        file: `${'"'.repeat(LIMITS.file - 8)}/${r}-${i}.ts`.slice(-LIMITS.file),
        title: '\\'.repeat(LIMITS.title),
        detail: `${r}-${i} ${'w '.repeat(LIMITS.detail / 2 - 4)}`.slice(0, LIMITS.detail),
        failure: 'f'.repeat(200),
        suggestion: 'g'.repeat(200),
        line: i + 1,
      }),
    )
    const answer = await world.call('review_report', { id, findings }, asReviewer(review, r))
    assert.notEqual(answer.isError, true)
    await world.call('review_finish', { id, verdict: 'request_changes', summary: 's'.repeat(LIMITS.summary) }, asReviewer(review, r))
  }
  await settle(world, viewer)
  // Every finding was posted, and links to the review on the pull request that it went in.
  await world.reviews.change(ROOT, id, (each) => {
    for (const [i, one] of each.findings.entries()) one.posted = { at: world.now(), url: `https://github.com/example/app/pull/12345#pullrequestreview-${3_000_000_000 + i}` }
  })
  await settle(world, viewer)
  // The drawer follows the reports, and draws every finding.
  assert.equal(viewer.findAll({ type: 'Checkbox' }).length, LIMITS.findings)
  const first = viewer.findAll({ type: 'Collapsible' })[0]
  assert.ok(first)
  await viewer.toggle(first)
  await settle(world, viewer)
  const view = viewer.read('/view') as Record<string, unknown>
  const viewSize = measure(view)
  assert.ok(viewSize <= 32 * 1024, `the view measures ${viewSize}`)
  assert.ok(measure({ ...view, detail: undefined }) <= 32 * 1024 - DETAIL_BUDGET, 'the rest of the view fits beside the open review')
  // So much does not fit: the expanded finding's text goes first, and the finding says so.
  const open = viewer.read('/view/detail/open') as Array<{ expanded: boolean; detail: string; preview: string; postedUrl: string }>
  assert.match(open.find((each) => each.expanded)?.detail ?? '', /holds too much/)
  assert.match(String(viewer.find({ type: 'Markdown' })?.props.content), /holds too much/, 'the drawer draws that sentence')
  // The findings name their reviewers by place, and each one's agent is drawn beside it.
  assert.deepEqual(
    [...new Set((viewer.read('/view/detail/open') as Array<{ reviewer: number }>).map((each) => each.reviewer))].sort(),
    [0, 1, 2],
  )
  const shared = measure({ ...(viewer.read() as Record<string, unknown>), view: undefined })
  assert.ok(shared <= 448 * 1024, `the shared model measures ${shared}`)
  assert.ok(shared * 10 <= 448 * 1024, `ten full projects at the longest names fit: one measures ${shared}`)
  assert.deepEqual(viewer.refusals, [])
  quiet(viewer)
  await viewer.close()
})

test('an open review that would not fit lets go of the expanded text first, then the previews, then the links', () => {
  const one = (id: string, expanded: boolean) => ({
    id,
    first: id === 'f1',
    severity: 'medium' as const,
    tone: 'warning' as const,
    file: 'src/a.ts',
    line: 1,
    lines: '1',
    title: 'A title',
    reviewer: 0,
    sent: false,
    posted: true,
    postedUrl: `https://github.com/example/app/pull/12#pullrequestreview-${id}`,
    checked: false,
    expanded,
    preview: 'p'.repeat(120),
    detail: expanded ? 'd'.repeat(4000) : '',
    failure: expanded ? 'f'.repeat(1000) : '',
    suggestion: '',
  })
  const detail = {
    key: 'k',
    notice: '',
    standing: '',
    here: true,
    url: '',
    running: false,
    reviewers: [],
    open: [one('f1', true), one('f2', false)],
    dismissed: [{ id: 'f3', text: `src/b.ts:1 ${'t'.repeat(150)}` }],
    hasOpen: true,
    hasDismissed: true,
    none: false,
    send: { text: 'Send', disabled: false, picker: true, ids: ['f1', 'f2'], seen: 0 },
    post: { text: 'Post', show: false, ids: [] },
    dismiss: { text: 'Dismiss', show: false, ids: [] },
  }
  assert.equal(fitDetail(detail), detail, 'what fits is left alone')
  const lessText = fitDetail(detail, measure(detail) - 1000)
  assert.match(lessText.open[0]?.detail ?? '', /holds too much/)
  assert.equal(lessText.open[0]?.failure, '')
  assert.equal(lessText.open[1]?.preview.length, 120, 'the previews stay while the text is enough')
  const noPreviews = fitDetail(detail, measure(lessText) - 10)
  assert.deepEqual(
    noPreviews.open.map((each) => each.preview),
    ['', ''],
  )
  assert.equal(noPreviews.open[0]?.title, 'A title', 'titles and files always stay')
  assert.ok(noPreviews.open[0]?.postedUrl, 'the links stay while dropping the previews is enough')
  const noLinks = fitDetail(detail, measure(noPreviews) - 10)
  assert.deepEqual(
    noLinks.open.map((each) => [each.posted, each.postedUrl]),
    [
      [true, ''],
      [true, ''],
    ],
  )
  assert.equal(noLinks.dismissed[0]?.text.length, 161, 'the links were enough, so the dismissed titles stay whole')
  assert.equal(fitDetail(detail, 100).dismissed[0]?.text.length, 40, 'last of all, the dismissed titles are cut')
})

test('a server with more reviews than the shared model holds leaves the oldest out of the list, and says how many', async () => {
  const now = Date.UTC(2026, 11, 7, 9, 0)
  const roots = Array.from({ length: 40 }, (_, i) => `/Users/dev/projects/p${i}`)
  const workspaces: Record<string, Record<string, unknown>> = {}
  roots.forEach((root, p) => {
    const reviews: Review[] = Array.from({ length: LIMITS.reviews }, (_, i) => ({
      id: `r${i + 1}`,
      subject: { kind: 'branch', folder: root, branch: `agent/${'n'.repeat(150)}`, base: 'm'.repeat(150) },
      workspaceId: 'ws-app',
      reviewers: [{ workspaceId: 'ws-app', agentId: `a${i}`, cli: 'claude-code', state: 'finished', verdict: 'approve', startedAt: now, endedAt: now }],
      findings: [],
      state: 'finished',
      createdAt: now - (p * LIMITS.reviews + i) * 1000,
      updatedAt: now,
      nextFinding: 1,
    }))
    const index: ReviewIndex = { version: 1, next: LIMITS.reviews + 1, rows: reviews.map(rowOf) }
    workspaces[root] = { reviews: index, ...Object.fromEntries(reviews.map((review) => [`review.${review.id}`, review])) }
  })
  const world = await setup({ storage: { global: { projects: { roots: [ROOT, ...roots] } }, workspaces } })
  const view = await open(world)
  await view.select({ type: 'Select' }, 'all')
  // As many rows as the panel can draw beside the rest of it, since the reader counts hidden rows too.
  const room = Math.floor((DRAWN.components - DRAWN.fixed - DRAWN.perProject * (roots.length + 2)) / DRAWN.perRow)
  assert.equal(view.findAll({ type: 'ListItem' }).length, room)
  assert.ok(view.find({ type: 'Text', text: `${roots.length * LIMITS.reviews - room} older reviews are not shown, to keep the panel small.` }))
  // The project with the oldest reviews keeps its newest five.
  await view.select({ type: 'Select' }, projectKey(roots.at(-1) ?? ''))
  assert.equal(view.findAll({ type: 'ListItem' }).length, 5)
  assert.ok(view.find({ type: 'Text', text: `${LIMITS.reviews - 5} older reviews are not shown, to keep the panel small.` }))
  await view.press({ type: 'ListItem' })
  assert.equal(view.find({ type: 'Drawer' })?.props.open, true)
  assert.ok(measure({ ...(view.read() as Record<string, unknown>), view: undefined }) <= 448 * 1024)
  quiet(view)
  await view.close()
})
