// The board's door, opened in the SDK's headless viewer as a BuildDog client
// opens it: one board for the machine, BuildDog's sidebar listing every
// project and each project's features, a filter for each viewer chosen by a
// row of the sidebar, moves drawn at once and answered by the worker, and a
// task's detail in the viewer's own view.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { doorNavProblem, railIconProblem } from '@builddog/extension-sdk'
import { type OpenedSurface, type OpenSurfaceOptions, openSurface } from '@builddog/extension-sdk/testing'

import { boardNav, featureFilter, filterRows, fittedModel, MODEL_CARDS, projectFilter, projectKey } from '../extension/src/board'
import { FILTER_KEY } from '../extension/src/door'
import { OpError } from '../extension/src/errors'
import { asChat, ROOT, setup } from './harness'
import { manifest } from './manifest'

const SITE = '/Users/dev/projects/site'

async function board(options: Parameters<typeof setup>[0] = {}) {
  const made = await setup({ workspaces: [{ id: 'ws-site', name: 'Site', folderPath: SITE, mode: 'standard' }], ...options })
  /** Opens the door, as the person does from the rail: in no workspace. */
  const open = async (more: Omit<OpenSurfaceOptions, 'panelId'> = {}) => {
    const viewer = await openSurface(made.fake, { panelId: 'board', ...more })
    await made.worker.door?.settled()
    await viewer.settled()
    return viewer
  }
  /** Waits for the worker to draw what changed, and for each viewer to take it. */
  const drawn = async (...viewers: OpenedSurface[]) => {
    await made.settled()
    await made.worker.door?.settled()
    for (const viewer of viewers) await viewer.settled()
  }
  return { ...made, open, drawn }
}

/** The sentence that a viewer's lane ends with when it is cut, or null. */
function moreIn(viewer: OpenedSurface, lane: string): string | null {
  let found: string | null = null
  const visit = (node: unknown, inLane: boolean) => {
    if (!node || typeof node !== 'object') return
    const { type, props, children } = node as { type: string; props: Record<string, unknown>; children: unknown[] }
    const here = type === 'Lane' ? props.id === lane : inLane
    if (here && type === 'BoardCard' && String(props.id).startsWith('more:')) found = String(props.title)
    for (const child of children ?? []) visit(child, here)
  }
  visit(viewer.tree(), false)
  return found
}

/** The titles of the tasks that a viewer draws in a lane. */
function cardsIn(viewer: OpenedSurface, lane: string): string[] {
  const titles: string[] = []
  const visit = (node: unknown, inLane: boolean) => {
    if (!node || typeof node !== 'object') return
    const { type, props, children } = node as { type: string; props: Record<string, unknown>; children: unknown[] }
    const here = type === 'Lane' ? props.id === lane : inLane
    if (here && type === 'BoardCard' && !String(props.id).startsWith('more:')) titles.push(String(props.title))
    for (const child of children ?? []) visit(child, here)
  }
  visit(viewer.tree(), false)
  return titles
}

/** The sidebar's rows as the window draws them: each row's label, and the section that it is under. */
const rows = (viewer: OpenedSurface) => viewer.nav()?.items.map((item) => [item.label, item.section ?? '']) ?? []

function clean(...viewers: OpenedSurface[]) {
  for (const viewer of viewers) {
    assert.deepEqual(viewer.errors, [])
    assert.deepEqual(viewer.warnings, [])
  }
}

test('Sprint Engine is a surface door with a glyph on the rail and the sidebar, and no panel', () => {
  const doors = manifest.contributes?.doors ?? []
  assert.deepEqual(
    doors.map((each) => [each.id, each.title, each.ui, each.entry, each.sidebar, each.railIcon]),
    [['board', 'Sprint Engine', 'surface', undefined, true, 'assets/sprint-engine.svg']],
  )
  assert.deepEqual(manifest.contributes?.panels ?? [], [])
  const svg = readFileSync(new URL('../extension/assets/sprint-engine.svg', import.meta.url), 'utf8')
  assert.equal(railIconProblem(svg), null)
  assert.ok(Buffer.byteLength(svg) <= 32 * 1024)
})

test('the door opens in no workspace, on every project, with every task and each project’s tasks in the sidebar', async () => {
  const { engine, owner, open, worker, late } = await board()
  await engine.add(ROOT, { title: 'App task' }, owner)
  await engine.add(SITE, { title: 'Site task' }, owner)
  const viewer = await open()
  assert.deepEqual(
    worker.door?.door.viewers().map((each) => each.workspaceId),
    [null],
  )
  assert.equal(viewer.read('/view/filter'), '*')
  assert.deepEqual(
    viewer.nav()?.items.map((item) => [item.id, item.section, item.label, item.detail, item.progress?.remaining]),
    [
      ['*', undefined, 'All tasks', '0 of 2 done', 2],
      [projectFilter(ROOT), 'app', 'No feature', '0 of 1 done', 1],
      [projectFilter(SITE), 'site', 'No feature', '0 of 1 done', 1],
    ],
  )
  assert.equal(viewer.nav()?.selected, '*')
  assert.equal(viewer.nav()?.create?.label, 'New feature')
  assert.deepEqual(cardsIn(viewer, 'triage'), ['App task', 'Site task'])
  assert.equal(viewer.read('/view/counts/triage'), 2)
  clean(viewer)
  assert.deepEqual(late, [])
})

test('a row of the sidebar filters that viewer’s board, a feature has a row under its project, and the door opens on the last row', async () => {
  const { engine, owner, open, drawn } = await board()
  const feature = await engine.addFeature(ROOT, 'Search', '')
  await engine.add(ROOT, { title: 'App task' }, owner)
  await engine.add(ROOT, { title: 'Search task', feature: feature.id }, owner)
  await engine.add(SITE, { title: 'Site task' }, owner)
  const one = await open()
  const two = await open()
  assert.deepEqual(rows(one), [
    ['All tasks', ''],
    ['Search', 'app'],
    ['No feature', 'app'],
    ['No feature', 'site'],
  ])

  await one.selectNavRow(featureFilter(feature.id))
  await drawn(one, two)
  assert.equal(one.nav()?.selected, featureFilter(feature.id))
  assert.deepEqual(cardsIn(one, 'triage'), ['Search task'])
  assert.equal(one.read('/view/counts/triage'), 1)
  // The other viewer chose nothing, so it still shows every task.
  assert.equal(two.nav()?.selected, '*')
  assert.deepEqual(cardsIn(two, 'triage'), ['App task', 'Search task', 'Site task'])

  // A new viewer opens on the row that was chosen last.
  const three = await open()
  assert.equal(three.nav()?.selected, featureFilter(feature.id))
  assert.deepEqual(cardsIn(three, 'triage'), ['Search task'])
  // And the other keeps what it shows.
  assert.deepEqual(cardsIn(two, 'triage'), ['App task', 'Search task', 'Site task'])

  // The project's last row holds only the tasks that have no feature.
  await one.selectNavRow(projectFilter(ROOT))
  await drawn(one)
  assert.deepEqual(cardsIn(one, 'triage'), ['App task'])
  await assert.rejects(one.selectNavRow('p:nowhere'), /no row "p:nowhere"/)
  clean(one, two, three)
})

test('a feature whose tasks are all done stands after the others, and its row says how far each is', async () => {
  const { engine, owner, open } = await board()
  const over = await engine.addFeature(ROOT, 'Finished', '')
  await engine.addFeature(ROOT, 'Empty', '')
  const under = await engine.addFeature(ROOT, 'Under way', '')
  const finished = await engine.add(ROOT, { title: 'One', feature: over.id }, owner)
  await engine.move(finished.id, 'done', undefined, owner)
  await engine.add(ROOT, { title: 'Two', feature: under.id }, owner)
  const viewer = await open()
  assert.deepEqual(
    viewer.nav()?.items.slice(1).map((item) => [item.label, item.progress?.done, item.progress?.remaining, item.detail]),
    [
      ['Empty', 0, 0, 'No tasks yet'],
      ['Under way', 0, 1, '0 of 1 done'],
      ['Finished', 1, 0, '1 of 1 done'],
    ],
  )
  clean(viewer)
})

test('while a feature is shown, a new task goes in it', async () => {
  const { engine, open, drawn } = await board()
  const feature = await engine.addFeature(SITE, 'Checkout', '')
  const viewer = await open()
  await viewer.selectNavRow(featureFilter(feature.id))
  await drawn(viewer)
  await viewer.type({ label: 'Add a task' }, 'Pay by card', { submit: true })
  await drawn(viewer)
  const added = (await engine.list()).find((row) => row.title === 'Pay by card')
  assert.deepEqual([added?.project, added?.featureId], [SITE, feature.id])
  assert.deepEqual(cardsIn(viewer, 'triage'), ['Pay by card'])
  clean(viewer)
})

test('a feature that the board remembered opens the door on it', async () => {
  const { engine, owner, open } = await board({ storage: { global: { [FILTER_KEY]: featureFilter('f1') } } })
  const feature = await engine.addFeature(ROOT, 'Search', '')
  assert.equal(feature.id, 'f1')
  await engine.add(ROOT, { title: 'Search task', feature: feature.id }, owner)
  await engine.add(SITE, { title: 'Site task' }, owner)
  const viewer = await open()
  assert.equal(viewer.nav()?.selected, featureFilter('f1'))
  assert.deepEqual(cardsIn(viewer, 'triage'), ['Search task'])
  clean(viewer)
})

test('a row that leaves the sidebar sends its viewers to every task', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'App task' }, owner)
  await engine.add(SITE, { title: 'Site task' }, owner)
  const viewer = await open()
  await viewer.selectNavRow(projectFilter(SITE))
  await drawn(viewer)
  await viewer.choose({ type: 'BoardCard', label: 'Site task' }, 'Archive')
  await drawn(viewer)
  assert.ok(!rows(viewer).some(([, section]) => section === 'site'))
  assert.equal(viewer.nav()?.selected, '*')
  assert.deepEqual(cardsIn(viewer, 'triage'), ['App task'])
  clean(viewer)
})

test('a project stands in the sidebar only while it has a task or a feature', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'App card' }, owner)
  const viewer = await open()
  // The site is open in BuildDog, but it has nothing on the board. A task can still be added to it.
  assert.deepEqual(rows(viewer), [
    ['All tasks', ''],
    ['No feature', 'app'],
  ])
  assert.deepEqual((viewer.read('/addTo') as Array<{ label: string }>).map((option) => option.label), ['Add to app', 'Add to site'])
  await engine.addFeature(SITE, 'Search', '')
  await engine.add(ROOT, { title: 'One more' }, owner)
  await drawn(viewer)
  assert.deepEqual(rows(viewer).at(-1), ['Search', 'site'])
  clean(viewer)
})

test('while every project is shown, a task goes in the project whose button adds it; otherwise in the one shown', async () => {
  const { engine, owner, open, drawn } = await board()
  const viewer = await open()
  const buttons = () => viewer.findAll({ type: 'Button' }).map((button) => button.text).filter((text) => text.startsWith('Add to'))
  // A button for each open project, drawn once the field holds words.
  assert.deepEqual(buttons(), [])
  assert.deepEqual(
    (viewer.read('/addTo') as Array<{ label: string }>).map((option) => option.label),
    ['Add to app', 'Add to site'],
  )
  await viewer.type({ label: 'Add a task' }, 'From every project')
  assert.deepEqual(buttons(), ['Add to app', 'Add to site'])
  // Enter does not choose a project for the person.
  await viewer.submit({ label: 'Add a task' })
  await drawn(viewer)
  assert.equal(viewer.refusals.at(-1)?.sentence, 'Press the button of the project that the task goes in.')
  await viewer.press({ type: 'Button', text: 'Add to site' })
  await drawn(viewer)
  assert.equal((await engine.list()).find((row) => row.title === 'From every project')?.project, SITE)
  assert.deepEqual(cardsIn(viewer, 'triage'), ['From every project'])
  assert.deepEqual(buttons(), [])

  // While a project's tasks are shown, Enter adds the task to it, and no button is drawn.
  await engine.add(ROOT, { title: 'First' }, owner)
  await drawn(viewer)
  await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(viewer)
  await viewer.type({ label: 'Add a task' }, 'In the app')
  assert.deepEqual(buttons(), [])
  await viewer.submit({ label: 'Add a task' })
  await drawn(viewer)
  const added = (await engine.list()).find((row) => row.title === 'In the app')
  assert.equal(added?.project, ROOT)
  assert.deepEqual(cardsIn(viewer, 'triage'), ['First', 'In the app'])
  clean(viewer)
})

test('a client that merges the board from several machines finds each list and count that the door declares', async () => {
  const { open } = await board()
  const viewer = await open()
  const door = manifest.contributes.doors.find((each) => each.id === 'board')
  const merge = door && 'merge' in door ? door.merge : undefined
  assert.deepEqual(merge, { lists: ['/lanes/*', '/addTo'], sum: ['/view/counts/*'], rows: ['*'] })
  // Each joined list is in the model, and each item has the key that its template names.
  const lanes = viewer.read('/lanes') as Record<string, Array<{ id: string }>>
  assert.ok(Object.keys(lanes).length > 0)
  for (const item of viewer.read('/addTo') as Array<{ value: string; label: string }>) assert.ok(item.value && item.label)
  // Each added-up count is a number.
  for (const count of Object.values(viewer.read('/view/counts') as Record<string, unknown>)) assert.equal(typeof count, 'number')
  clean(viewer)
})

test('with no project open, a task cannot be added, and the door says why', async () => {
  const { open, drawn, fake } = await board()
  fake.services.workspaces.close('ws-site')
  fake.services.workspaces.close('ws-app')
  const viewer = await open()
  await viewer.type({ label: 'Add a task' }, 'Lost', { submit: true })
  await drawn(viewer)
  assert.match(viewer.refusals.at(-1)?.sentence ?? '', /Open a project in BuildDog first/)
  await viewer.pressNavCreate()
  await drawn(viewer)
  assert.match(viewer.refusals.at(-1)?.sentence ?? '', /Open a project in BuildDog first/)
})

test('the sidebar’s New feature asks for a name, adds it to the project shown or chosen, and shows the feature', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(SITE, { title: 'Site task' }, owner)
  const viewer = await open()
  await viewer.selectNavRow(projectFilter(SITE))
  await drawn(viewer)
  await viewer.pressNavCreate()
  await drawn(viewer)
  assert.equal(viewer.read('/view/featureDialog'), true)
  // The project is the one shown, so the dialog does not ask for it.
  assert.equal(viewer.find({ type: 'Select', label: 'The project that the feature belongs to' }), null)
  await viewer.type({ label: 'The feature’s name' }, 'Checkout')
  await viewer.confirm({ role: 'dialog', label: 'New feature' })
  await drawn(viewer)
  assert.deepEqual(viewer.refusals, [])
  const [feature] = await engine.features(SITE)
  assert.equal(feature?.name, 'Checkout')
  assert.equal(viewer.read('/view/featureDialog'), false)
  assert.equal(viewer.nav()?.selected, featureFilter(feature?.id ?? ''))
  assert.ok(rows(viewer).some(([label, section]) => label === 'Checkout' && section === 'site'))

  // While every project is shown, the dialog asks for the project.
  await viewer.selectNavRow('*')
  await drawn(viewer)
  await viewer.pressNavCreate()
  await drawn(viewer)
  const picker = { type: 'Select', label: 'The project that the feature belongs to' }
  assert.ok(viewer.find(picker))
  await viewer.select(picker, projectKey(ROOT))
  await viewer.type({ label: 'The feature’s name' }, 'Login', { submit: true })
  await drawn(viewer)
  assert.deepEqual(
    (await engine.features(ROOT)).map((each) => each.name),
    ['Login'],
  )
  assert.equal(viewer.nav()?.selected, featureFilter((await engine.features(ROOT))[0]?.id ?? ''))
  clean(viewer)
})

test('the sidebar’s list is one that the window takes, however many features there are', () => {
  const features = Array.from({ length: 1_200 }, (_, at) => ({ id: `f${at}`, project: ROOT, name: `Feature ${at}`, archived: false }))
  const nav = boardNav(filterRows({ rows: [], features, projects: [ROOT] }))
  assert.equal(doorNavProblem(nav), null)
  assert.equal(nav.items[0]?.label, 'All tasks')
})

test('while every project is shown, a card names its project, and the drawer always does', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'App card' }, owner)
  await engine.add(SITE, { title: 'Site card' }, owner)
  const viewer = await open()
  const texts = (label: string) => JSON.stringify(viewer.find({ type: 'BoardCard', label }))
  assert.match(texts('App card'), /"app"/)
  assert.match(texts('Site card'), /"site"/)
  await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(viewer)
  assert.doesNotMatch(texts('App card'), /"app"/)
  await viewer.press({ type: 'BoardCard', label: 'App card' })
  await drawn(viewer)
  assert.equal(viewer.read('/view/task/project'), 'app')
  assert.ok(viewer.find({ type: 'Text', text: 'app' }))
  clean(viewer)
})

test('a task’s web links open in the browser after a press, and its chat comes forward from its workspace', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(SITE, { title: 'A' }, owner)
  await engine.link('t1', { kind: 'pull_request', url: 'https://github.com/team/site/pull/7', title: 'Fix the header' }, owner)
  await engine.link('t1', { kind: 'chat', url: 'builddog://chat/ws-site/?agent=agent-9', title: 'The chat that fixed it' }, owner)
  const viewer = await open()
  await viewer.press({ type: 'BoardCard', label: 'A' })
  await drawn(viewer)
  await viewer.press({ type: 'Link', text: '#7 Fix the header' })
  assert.deepEqual(viewer.openedUrls, ['https://github.com/team/site/pull/7'])
  await viewer.press({ type: 'Link', text: 'The chat that fixed it' })
  // A door is in no workspace, so the chat is named by its agent's id and its workspace.
  assert.deepEqual(viewer.openedChats, [{ id: 'agent-9', workspaceId: 'ws-site' }])
  clean(viewer)
})

test('a Ready task of a project with no workspace open starts in a workspace that the board opens', async () => {
  const { engine, owner, fake, chats, settled } = await board()
  fake.services.workspaces.close('ws-site')
  // The project's folder is a git repository, so its chat starts in a worktree. The fake names the first workspace that it makes so.
  fake.services.workspaces.setGitInfo('ws-created-1', { branch: 'main', remotes: [] })
  await engine.setSettings({ pickUpReady: true })
  await engine.add(SITE, { title: 'Closed project task' }, owner)
  await engine.move('t1', 'ready', undefined, owner)
  await settled()
  assert.deepEqual(
    fake.services.workspaces.created.map((input) => [input.name, input.folderPath]),
    [['Site', SITE]],
  )
  const task = await engine.get('t1')
  assert.equal(task.launch?.failed, undefined)
  assert.equal(task.lane, 'in_progress')
  assert.equal(task.project, SITE)
  assert.equal(chats().length, 1)
  assert.notEqual(chats()[0]?.input.workspaceId, 'ws-app', 'the chat runs in the project’s own workspace')
})

test('a project whose folder is gone waits, and says why once', async () => {
  const { engine, owner, fake, chats, settled } = await board({ exists: (folder) => folder !== SITE })
  const warned: string[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => void warned.push(args.join(' '))
  try {
    fake.services.workspaces.close('ws-site')
    await engine.setSettings({ pickUpReady: true })
    await engine.add(SITE, { title: 'Gone project task' }, owner)
    await engine.move('t1', 'ready', undefined, owner)
    await settled()
    assert.deepEqual(fake.services.workspaces.created, [])
    assert.equal(chats().length, 0)
    assert.equal((await engine.get('t1')).lane, 'ready')
    assert.equal(warned.filter((line) => line.includes('folder is gone')).length, 1)
  } finally {
    console.warn = warn
  }
})

test('the board draws its lanes and cards without errors or warnings', async () => {
  const { engine, owner, open, late } = await board()
  await engine.add(ROOT, { title: 'Write the tests', body: 'All of them.' }, owner)
  const viewer = await open()
  assert.deepEqual(cardsIn(viewer, 'triage'), ['Write the tests'])
  clean(viewer)
  assert.deepEqual(late, [])
})

test('a move is drawn at once, applied by the worker, and shows for a second viewer', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  await engine.add(ROOT, { title: 'B' }, owner)
  const one = await open()
  const two = await open()
  one.hold()
  await one.move({ type: 'BoardCard', label: 'B' }, { toLaneId: 'ready', index: 0 })
  // The viewer that moved the card draws it in its new lane before the worker answers.
  assert.deepEqual(cardsIn(one, 'ready'), ['B'])
  await one.release()
  await drawn(one, two)
  assert.deepEqual(one.refusals, [])
  assert.equal((await engine.get('t2')).lane, 'ready')
  assert.deepEqual(cardsIn(two, 'ready'), ['B'])
  assert.deepEqual(cardsIn(two, 'triage'), ['A'])
  assert.equal(two.read('/view/counts/ready'), 1)
  assert.equal(two.read('/view/counts/triage'), 1)

  // A move within a lane puts the card before the one that it was dropped in front of.
  await engine.add(ROOT, { title: 'C' }, owner)
  await drawn(one, two)
  await two.move({ type: 'BoardCard', label: 'C' }, { toLaneId: 'triage', index: 0 })
  await drawn(one, two)
  assert.deepEqual(cardsIn(one, 'triage'), ['C', 'A'])
  assert.deepEqual(
    (await engine.list({ lane: 'triage' })).map((row) => row.title),
    ['C', 'A'],
  )
  clean(one, two)
})

test('a move that the worker refuses goes back, with its sentence', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  const viewer = await open()
  viewer.hold()
  // The task moves on before the viewer has drawn it.
  await engine.move('t1', 'in_progress', undefined, owner)
  await viewer.move({ type: 'BoardCard', label: 'A' }, { toLaneId: 'ready', index: 0 })
  assert.deepEqual(cardsIn(viewer, 'ready'), ['A'])
  await viewer.release()
  await drawn(viewer)
  assert.deepEqual(
    viewer.refusals.map((refusal) => refusal.sentence),
    ['Task t1 is in In progress now, so it was not moved.'],
  )
  assert.deepEqual(cardsIn(viewer, 'ready'), [])
  assert.deepEqual(cardsIn(viewer, 'in_progress'), ['A'])
  assert.equal((await engine.get('t1')).lane, 'in_progress')
})

test('the drawer’s lane picker moves a task, as a drag does where a card cannot be dragged', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  await engine.add(ROOT, { title: 'B', lane: 'ready' }, owner)
  const viewer = await open()
  await viewer.press({ type: 'BoardCard', label: 'A' })
  await drawn(viewer)
  await viewer.select({ type: 'Select', label: 'Lane' }, 'ready')
  await drawn(viewer)
  assert.deepEqual(viewer.refusals, [])
  assert.deepEqual(cardsIn(viewer, 'ready'), ['B', 'A'])
  assert.equal(viewer.read('/view/task/lane'), 'ready')
  clean(viewer)
})

test('an agent’s change through the tools reaches an open board', async () => {
  const { fake, open, drawn } = await board()
  const viewer = await open()
  const agent = asChat({ workspaceId: 'ws-app', agentId: 'agent-a' })
  await fake.tools.call('sprint_add', { title: 'From an agent' }, agent)
  await drawn(viewer)
  assert.deepEqual(cardsIn(viewer, 'triage'), ['From an agent'])
  await fake.tools.call('sprint_note', { id: 't1', text: 'Halfway there.' }, agent)
  await drawn(viewer)
  assert.equal(viewer.find({ type: 'BoardCard', label: 'From an agent' })?.props.description, 'Halfway there.')
  clean(viewer)
})

test('a task’s detail loads into the viewer’s own view, and stays out of the shared model', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A', body: '# Plan\n\nDo it well.' }, owner)
  await engine.link('t1', { kind: 'pull_request', url: 'https://github.com/team/app/pull/12', title: 'Fix the form' }, owner)
  const one = await open()
  const two = await open()
  await one.press({ type: 'BoardCard', label: 'A' })
  await drawn(one, two)
  assert.equal(one.read('/view/drawer'), true)
  assert.equal(one.read('/view/task/title'), 'A')
  assert.match(String(one.read('/view/task/body')), /Do it well/)
  assert.ok(one.find({ type: 'Link', text: '#12 Fix the form' }))
  assert.equal(two.read('/view/task'), undefined)
  assert.ok(!JSON.stringify(one.read('/lanes')).includes('Do it well'))

  // A note written in the drawer reaches the task, and another viewer with it open sees it.
  await two.press({ type: 'BoardCard', label: 'A' })
  await one.type({ label: 'A note' }, 'Keep it short.')
  await one.press({ type: 'Button', text: 'Add the note' })
  await drawn(one, two)
  assert.equal((await engine.get('t1')).log.at(-1)?.text, 'Keep it short.')
  assert.ok((two.read('/view/task/notes') as Array<{ text: string }>).some((note) => note.text === 'Keep it short.'))
  assert.equal(one.read('/view/note'), undefined)

  // Editing starts from the task's own text and saves what the person changed.
  await one.choose({ type: 'IconButton', label: 'More for this task' }, 'Edit')
  await drawn(one)
  assert.deepEqual(one.read('/view/edit'), { title: 'A', body: '# Plan\n\nDo it well.' })
  await one.type({ label: 'Title' }, 'A, renamed', { replace: true })
  await one.press({ type: 'Button', text: 'Save' })
  await drawn(one, two)
  assert.equal((await engine.get('t1')).title, 'A, renamed')
  assert.equal(two.read('/view/task/title'), 'A, renamed')
  assert.deepEqual(cardsIn(two, 'triage'), ['A, renamed'])
  clean(one, two)
})

test('a task in review is answered from its drawer, and a task is deleted from its card', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  await engine.add(ROOT, { title: 'B' }, owner)
  await engine.move('t1', 'in_review', undefined, owner)
  const viewer = await open()
  await viewer.press({ type: 'BoardCard', label: 'A' })
  await drawn(viewer)
  await viewer.press({ type: 'Button', text: 'Approve' })
  await drawn(viewer)
  assert.equal((await engine.get('t1')).lane, 'done')
  assert.deepEqual(cardsIn(viewer, 'done'), ['A'])

  await viewer.choose({ type: 'BoardCard', label: 'B' }, 'Delete…')
  await drawn(viewer)
  assert.equal(viewer.read('/view/confirm'), true)
  await viewer.confirm({ role: 'dialog', label: 'Delete this task?' })
  await drawn(viewer)
  assert.deepEqual((await engine.list({ includeArchived: true })).map((row) => row.id), ['t1'])
  assert.deepEqual(cardsIn(viewer, 'triage'), [])
  clean(viewer)
})

test('with very many tasks, each lane draws its first cards and states its real count', async () => {
  const { engine, owner, open, worker } = await board()
  for (let i = 1; i <= 400; i += 1) await engine.add(ROOT, { title: `Task ${i} ${'x'.repeat(100)}`, lane: i % 2 ? 'ready' : 'triage' }, owner)
  const viewer = await open()
  assert.equal(viewer.read('/view/counts/ready'), 200)
  assert.equal(cardsIn(viewer, 'ready').length, 50)
  assert.ok(cardsIn(viewer, 'ready')[0]?.startsWith('Task 1 '))
  const model = worker.door?.door.model(null).read()
  assert.ok(Buffer.byteLength(JSON.stringify(model)) < 448 * 1024)
  clean(viewer)
})

test('a card dropped below the last card that a viewer draws in a full lane goes just after that card', async () => {
  const { engine, owner, open, drawn } = await board()
  // Ready holds 60 tasks of each project, one after the other, so the app's filter draws 50 and hides 10.
  for (let i = 1; i <= 60; i += 1) {
    await engine.add(ROOT, { title: `App ${i}`, lane: 'ready' }, owner)
    await engine.add(SITE, { title: `Site ${i}`, lane: 'ready' }, owner)
  }
  await engine.add(ROOT, { title: 'Dropped' }, owner)
  const viewer = await open()
  const shown = cardsIn(viewer, 'ready')
  assert.equal(shown.length, 50)
  await viewer.move({ type: 'BoardCard', label: 'Dropped' }, { toLaneId: 'ready', index: 50 })
  await drawn(viewer)
  assert.deepEqual(viewer.refusals, [])
  const ready = (await engine.list({ lane: 'ready' })).map((row) => row.title)
  assert.equal(ready[ready.indexOf(shown.at(-1) as string) + 1], 'Dropped')
  // The viewer that dropped it still draws it, at the bottom of what it draws.
  assert.equal(cardsIn(viewer, 'ready').at(-1), 'Dropped')
  assert.equal(cardsIn(viewer, 'ready').length, 50)
  assert.equal(ready.filter((title) => title.startsWith('App')).length, 60)
  clean(viewer)
})

test('the shared model holds at most 300 cards, whatever filters its viewers use', () => {
  const lanes = ['triage', 'ready', 'in_progress', 'in_review'] as const
  const rows = [ROOT, SITE].flatMap((project, p) =>
    Array.from({ length: 400 }, (_, i) => ({
      id: `t${p * 1000 + i + 1}`,
      project,
      title: `Task ${i}`,
      lane: lanes[i % 4] as (typeof lanes)[number],
      order: i,
      archived: false,
      pullRequests: [],
      updatedAt: 0,
    })),
  )
  const state = { rows, features: [], projects: [ROOT, SITE], settings: { pickUpReady: false, maxAgents: 3 }, working: new Set<string>(), now: 0 }
  const model = fittedModel(state, ['*', projectFilter(ROOT), projectFilter(SITE)])
  const cards = Object.values(model.lanes).reduce((total, lane) => total + lane.length, 0)
  assert.ok(cards <= MODEL_CARDS, `${cards} cards`)
  // Every filter still draws the first cards of each lane.
  for (const filter of ['*', projectFilter(ROOT), projectFilter(SITE)]) assert.ok(model.lanes.ready.filter((card) => card.in.includes(filter)).length >= 20)
})

test('a cut lane says how many tasks it hides, and draws a task that its viewer just added or has open', async () => {
  const { engine, owner, open, drawn } = await board()
  for (let i = 1; i <= 60; i += 1) await engine.add(ROOT, { title: `Task ${i}` }, owner)
  const viewer = await open()
  // Enter adds a task to the project that the viewer shows.
  await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(viewer)
  const other = await open()
  assert.equal(cardsIn(viewer, 'triage').length, 50)
  assert.equal(moreIn(viewer, 'triage'), '10 more tasks are not shown.')
  assert.equal(moreIn(viewer, 'ready'), null)

  await viewer.type({ label: 'Add a task' }, 'Brand new', { submit: true })
  await drawn(viewer, other)
  assert.deepEqual(viewer.refusals, [])
  assert.equal(cardsIn(viewer, 'triage').at(-1), 'Brand new')
  assert.equal(cardsIn(viewer, 'triage').length, 50)
  assert.equal(moreIn(viewer, 'triage'), '11 more tasks are not shown.')
  assert.equal(viewer.read('/view/counts/triage'), 61)

  // A task open in a drawer stays drawn when it is moved below the cut.
  await other.press({ type: 'BoardCard', label: 'Task 1' })
  await engine.move('t1', 'triage', 1000, owner)
  await drawn(viewer, other)
  assert.equal(cardsIn(other, 'triage').at(-1), 'Task 1')
  assert.equal(cardsIn(other, 'triage').length, 50)

  // The sentence is not a task: it cannot be moved, archived or opened.
  const more = viewer.find({ type: 'BoardCard', label: '11 more tasks are not shown.' })
  assert.equal(more?.props.draggable, false)
  await viewer.press({ type: 'BoardCard', label: '11 more tasks are not shown.' })
  await drawn(viewer)
  assert.deepEqual(viewer.refusals, [])
  assert.equal(viewer.read('/view/drawer'), false)
  clean(viewer, other)
})

test('a model holds only the filters that its viewers use, so one project keeps its full lanes', () => {
  const lanes = ['triage', 'ready', 'in_progress', 'in_review'] as const
  const THIRD = '/Users/dev/projects/docs'
  const rows = [ROOT, SITE, THIRD].flatMap((project, p) =>
    Array.from({ length: 400 }, (_, i) => ({
      id: `t${p * 1000 + i + 1}`,
      project,
      title: `Task ${i}`,
      lane: lanes[i % 4] as (typeof lanes)[number],
      order: i,
      archived: false,
      pullRequests: [],
      updatedAt: 0,
    })),
  )
  const state = { rows, features: [], projects: [ROOT, SITE, THIRD], settings: { pickUpReady: false, maxAgents: 3 }, working: new Set<string>(), now: 0 }
  const model = fittedModel(state, [projectFilter(ROOT)])
  for (const lane of lanes) {
    assert.equal(model.lanes[lane].filter((card) => card.task).length, 50)
    assert.ok(model.lanes[lane].every((card) => card.in.join() === projectFilter(ROOT)))
  }
  // The sidebar still offers every project.
  assert.equal(model.nav.items[0]?.id, '*')
})

test('the archive lists what a card archived, and a task is restored from it; a start is chosen in the drawer', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  await engine.add(ROOT, { title: 'B', lane: 'ready' }, owner)
  const viewer = await open()
  await viewer.choose({ type: 'BoardCard', label: 'A' }, 'Archive')
  await drawn(viewer)
  assert.deepEqual(cardsIn(viewer, 'triage'), [])
  await viewer.press({ type: 'IconButton', label: 'Archived tasks' })
  await drawn(viewer)
  await viewer.press({ type: 'ListItem', label: 'A' })
  await drawn(viewer)
  await viewer.press({ type: 'Button', text: 'Restore' })
  await drawn(viewer)
  assert.deepEqual(cardsIn(viewer, 'triage'), ['A'])
  // With nothing archived, the archive says so for every project, or for the row that the viewer shows.
  await viewer.press({ type: 'IconButton', label: 'Archived tasks' })
  await drawn(viewer)
  assert.equal(viewer.read('/view/archivedMore'), 'No task is archived.')
  await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(viewer)
  assert.equal(viewer.read('/view/archivedMore'), 'No task without a feature is archived.')

  await viewer.press({ type: 'BoardCard', label: 'B' })
  await drawn(viewer)
  await viewer.select({ type: 'Select', label: 'When it starts' }, 'at')
  await drawn(viewer)
  const start = (await engine.get('t2')).start
  assert.equal(start?.kind, 'at')
  assert.equal(viewer.read('/view/task/start'), 'at')
  clean(viewer)
})

test('a press that is sent twice is done once, and the second is refused with a sentence', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  await engine.move('t1', 'in_review', undefined, owner)
  const viewer = await open()
  // Enter adds a task to the project that the viewer shows.
  await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(viewer)

  // Enter pressed twice before the field was emptied.
  viewer.hold()
  await viewer.type({ label: 'Add a task' }, 'Once', { submit: true })
  await viewer.submit({ label: 'Add a task' })
  await viewer.release()
  await drawn(viewer)
  assert.deepEqual((await engine.list()).filter((row) => row.title === 'Once').length, 1)
  assert.deepEqual(viewer.refusals.map((refusal) => refusal.sentence), ['“Once” was just added.'])

  // A note added twice, and Done pressed twice.
  await viewer.press({ type: 'BoardCard', label: 'A' })
  await drawn(viewer)
  viewer.hold()
  await viewer.type({ label: 'A note' }, 'Only once.')
  await viewer.press({ type: 'Button', text: 'Add the note' })
  await viewer.press({ type: 'Button', text: 'Add the note' })
  await viewer.press({ type: 'Button', text: 'Approve' })
  await viewer.press({ type: 'Button', text: 'Approve' })
  await viewer.release()
  await drawn(viewer)
  const task = await engine.get('t1')
  assert.equal(task.log.filter((note) => note.text === 'Only once.').length, 1)
  assert.equal(task.lane, 'done')
  assert.deepEqual(viewer.refusals.slice(1).map((refusal) => refusal.sentence), [
    'That note was just added.',
    'Task t1 is in Done now, so it was not moved.',
  ])

  // The same words added again on purpose, as soon as the first is drawn, go in: a task and a note alike.
  await viewer.type({ label: 'Add a task' }, 'Once', { submit: true })
  await drawn(viewer)
  await viewer.type({ label: 'A note' }, 'Only once.')
  await viewer.press({ type: 'Button', text: 'Add the note' })
  await drawn(viewer)
  assert.equal((await engine.list()).filter((row) => row.title === 'Once').length, 2)
  assert.equal((await engine.get('t1')).log.filter((note) => note.text === 'Only once.').length, 2)
  assert.equal(viewer.refusals.length, 3)
})

test('a press whose operation throws can be pressed again, and a move checks again under the lock that its task is still on the board', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  const viewer = await open()
  // Enter adds a task to the project that the viewer shows.
  await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(viewer)
  const add = engine.add
  engine.add = async () => {
    throw new Error('The disk is full.')
  }
  await viewer.type({ label: 'Add a task' }, 'Again', { submit: true }).catch(() => {})
  await viewer.settled()
  engine.add = add
  // The same press at the same revision is not taken for a second press of the first, which failed.
  await viewer.submit({ label: 'Add a task' })
  await drawn(viewer)
  assert.equal((await engine.list()).filter((row) => row.title === 'Again').length, 1)
  assert.ok(viewer.refusals.every((refusal) => !/was just added/.test(refusal.sentence)))

  // Another viewer archives the task after this move read the board, and before it took the lock.
  const readIndex = engine.readIndex
  engine.readIndex = async () => {
    const index = await readIndex()
    await engine.archive('t1', true, owner)
    return index
  }
  await viewer.move({ type: 'BoardCard', label: 'A' }, { toLaneId: 'ready', index: 0 })
  engine.readIndex = readIndex
  await drawn(viewer)
  assert.match(viewer.refusals.at(-1)?.sentence ?? '', /Task t1 is archived now, so it was not moved\./)
  assert.equal((await engine.get('t1')).lane, 'triage')
})

test('a refused change of the board’s settings sets the switch and the picker back', async () => {
  const { engine, open, drawn } = await board()
  const viewer = await open()
  await viewer.toggle({ type: 'Collapsible' })
  const picker = { type: 'AgentPicker', label: 'Agent for the board’s tasks' }
  assert.equal(viewer.find({ type: 'Switch' })?.props.checked, false)
  assert.equal(viewer.find(picker)?.props.cli, 'claude-code')
  const setSettings = engine.setSettings
  engine.setSettings = async () => {
    throw new OpError('unavailable', 'The board could not save its settings.')
  }
  await viewer.toggle({ type: 'Switch' })
  await drawn(viewer)
  assert.equal(viewer.refusals.at(-1)?.sentence, 'The board could not save its settings.')
  assert.equal(viewer.find({ type: 'Switch' })?.props.checked, false)
  await viewer.pick(picker, { cli: 'codex' })
  await drawn(viewer)
  assert.equal(viewer.refusals.length, 2)
  assert.equal(viewer.find(picker)?.props.cli, 'claude-code')
  engine.setSettings = setSettings
  await viewer.toggle({ type: 'Switch' })
  await drawn(viewer)
  assert.equal(viewer.find({ type: 'Switch' })?.props.checked, true)
  assert.equal((await engine.settings()).pickUpReady, true)
  clean(viewer)
})

test('choosing another CLI without a model clears the model of the old one', async () => {
  const { engine, open, drawn } = await board()
  const viewer = await open()
  await viewer.toggle({ type: 'Collapsible' })
  const picker = { type: 'AgentPicker', label: 'Agent for the board’s tasks' }
  await engine.setSettings({ cli: 'claude-code', model: 'opus' })
  await viewer.pick(picker, { cli: 'codex' })
  await drawn(viewer)
  const settings = await engine.settings()
  assert.equal(settings.cli, 'codex')
  assert.equal(settings.model, undefined)
  clean(viewer)
})

test('a viewer that cannot be written to does not stop the others, and is sent what it missed once it can be', async () => {
  const { engine, owner, open, drawn, worker } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  const broken = await open()
  const fine = await open()
  // Both show the app, so that a task of the site changes nothing that they show.
  for (const viewer of [broken, fine]) await viewer.selectNavRow(projectFilter(ROOT))
  await drawn(broken, fine)
  const surface = worker.door?.door as { view: (id: string) => { write: (path: string, value: unknown) => void; remove: (path: string) => void } }
  const view = surface.view.bind(surface)
  let failing = true
  surface.view = (id) => {
    const writer = view(id)
    if (id !== broken.viewerId) return writer
    return {
      write: (path, value) => {
        if (failing) throw new Error('The connection dropped.')
        writer.write(path, value)
      },
      remove: (path) => writer.remove(path),
    }
  }
  const warn = console.warn
  console.warn = () => {}
  try {
    await engine.add(ROOT, { title: 'B' }, owner)
    await drawn(broken, fine)
    // The viewer after the broken one is still drawn.
    assert.equal(fine.read('/view/counts/triage'), 2)
    assert.equal(broken.read('/view/counts/triage'), 1)
    failing = false
    await engine.add(SITE, { title: 'Elsewhere' }, owner)
    await drawn(broken, fine)
    // The counts of the app did not change since, but they were never sent, so they go now.
    assert.equal(broken.read('/view/counts/triage'), 2)
  } finally {
    console.warn = warn
    surface.view = view
  }
})

test('a viewer that may only look is shown no control that changes the board', async () => {
  const { engine, owner, fake, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  const looking = await openSurface(fake, {
    panelId: 'board',
    invoker: { clientId: 'phone', deviceName: 'Phone', grants: ['extension:read'] },
  })
  const owning = await openSurface(fake, { panelId: 'board' })
  await drawn(looking, owning)
  assert.equal(looking.read('/view/canOperate'), false)
  assert.equal(owning.read('/view/canOperate'), true)
  assert.equal(looking.find({ type: 'Input', label: 'Add a task' }), null)
  assert.ok(owning.find({ type: 'Input', label: 'Add a task' }))
  // A search needs the shared model to take the cards that match.
  assert.equal(looking.find({ type: 'Input', label: 'Search these tasks' }), null)
  assert.ok(owning.find({ type: 'Input', label: 'Search these tasks' }))
  assert.equal(looking.find({ type: 'BoardCard', label: 'A' })?.props.draggable, false)
  // Opening the settings changes only its own window, so it may; every control in them is disabled.
  await looking.toggle({ type: 'Collapsible' })
  for (const type of ['Switch', 'AgentPicker', 'Select']) assert.equal(looking.find({ type })?.props.disabled, true)
  assert.equal(looking.find({ type: 'IconButton', label: 'Archived tasks' }), null)
  assert.ok(owning.find({ type: 'IconButton', label: 'Archived tasks' }))
  await assert.rejects(looking.move({ type: 'BoardCard', label: 'A' }, { toLaneId: 'ready', index: 0 }))
  // A card's press cannot be bound to the viewer's rights, so BuildDog refuses it with its own sentence.
  await looking.press({ type: 'BoardCard', label: 'A' })
  await drawn(looking)
  assert.deepEqual(looking.refusals.map((refusal) => refusal.sentence), ['Phone may look at this panel but not change it.'])
  assert.equal(looking.read('/view/drawer'), false)
  clean(looking, owning)
})

test('a viewer without the rights to chats cannot start an agent, or stop or message one, through the board', async () => {
  const { engine, owner, fake, drawn, worker, chats, settled } = await board()
  await engine.add(ROOT, { title: 'Held' }, owner)
  await engine.add(ROOT, { title: 'Waiting' }, owner)
  await engine.add(ROOT, { title: 'Scheduled' }, owner)
  // The board starts a chat for Held, and then picks up every task that enters Ready.
  await engine.setSettings({ pickUpReady: true, maxAgents: 1 })
  await engine.move('t1', 'ready', 0, owner)
  await settled()
  assert.equal((await engine.get('t1')).holder?.ownChat, true)
  const tablet = await openSurface(fake, {
    panelId: 'board',
    invoker: { clientId: 'tablet', deviceName: 'Tablet', grants: ['extension:read', 'extension:operate'] },
  })
  await drawn(tablet)
  assert.equal(tablet.read('/view/canOperate'), true)
  assert.equal(tablet.read('/view/canStart'), false)
  await tablet.toggle({ type: 'Collapsible' })
  assert.equal(tablet.find({ type: 'Switch' })?.props.disabled, true)
  // More places at once would start agents too.
  assert.equal(tablet.find({ type: 'Select', label: 'How many agents work at once' })?.props.disabled, true)

  // A task moved into Ready would be started by the board.
  await tablet.move({ type: 'BoardCard', label: 'Waiting' }, { toLaneId: 'ready', index: 0 })
  await drawn(tablet)
  assert.match(tablet.refusals.at(-1)?.sentence ?? '', /needs the right to create chats/)
  assert.equal((await engine.get('t2')).lane, 'triage')

  // Archiving a task stops the chat that the board started for it.
  await tablet.choose({ type: 'BoardCard', label: 'Held' }, 'Archive')
  await drawn(tablet)
  assert.match(tablet.refusals.at(-1)?.sentence ?? '', /needs the right to operate chats/)
  assert.equal((await engine.get('t1')).archived, false)

  // A start is refused by the worker too, for a window that sends it although the control is disabled.
  await tablet.press({ type: 'BoardCard', label: 'Scheduled' })
  await drawn(tablet)
  assert.equal(tablet.find({ type: 'Select', label: 'When it starts' })?.props.disabled, true)
  worker.door?.door.view(tablet.viewerId).write('/view/canStart', true)
  await tablet.settled()
  await tablet.select({ type: 'Select', label: 'When it starts' }, 'now')
  await drawn(tablet)
  assert.match(tablet.refusals.at(-1)?.sentence ?? '', /needs the right to create chats/)
  assert.equal((await engine.get('t3')).start, undefined)
  assert.equal(chats().length, 1)

  // A window that may create chats starts one.
  const laptop = await openSurface(fake, {
    panelId: 'board',
    invoker: { clientId: 'laptop', deviceName: 'Laptop', grants: ['extension:read', 'extension:operate', 'conversation:create'] },
  })
  await drawn(laptop)
  await laptop.press({ type: 'BoardCard', label: 'Scheduled' })
  await drawn(laptop)
  await laptop.select({ type: 'Select', label: 'When it starts' }, 'now')
  await drawn(laptop)
  assert.deepEqual(laptop.refusals, [])
  // "As soon as an agent is free" is kept as a start at the moment that it was chosen.
  assert.equal((await engine.get('t3')).start?.kind, 'at')
  clean(tablet, laptop)
})

test('a viewer’s view stays within 32 KiB with every field at its longest', async () => {
  const { engine, owner, open, drawn } = await board()
  const long = (length: number) => '"\\<'.repeat(Math.ceil(length / 3)).slice(0, length)
  const id = `${'model'.repeat(25)}-x`.slice(0, 120)
  await engine.setSettings({ cli: `claude-code-${'x'.repeat(100)}`, model: id })
  await engine.add(ROOT, { title: long(200), body: long(100_000), cli: `codex-${'y'.repeat(100)}`, model: id }, owner)
  for (let i = 0; i < 10; i += 1) {
    await engine.link('t1', { kind: 'pull_request', url: `https://github.com/team/${'r'.repeat(240)}/pull/${i + 1}`, title: long(200) }, owner)
  }
  for (let i = 0; i < 10; i += 1) {
    await engine.link('t1', { kind: 'other', url: `https://example.com/${i}/${'p'.repeat(1_950)}`, title: long(200) }, owner)
  }
  for (let i = 0; i < 150; i += 1) await engine.note('t1', long(4_000), owner)
  const viewer = await open()
  await viewer.press({ type: 'BoardCard' })
  await drawn(viewer)
  assert.equal(viewer.read('/view/task/id'), 't1')
  const size = () => Buffer.byteLength(JSON.stringify(viewer.read('/view')))
  assert.ok(size() < 32 * 1024, `${size()} bytes`)
  assert.equal(viewer.read('/view/task/hasHiddenNotes'), true)

  // A body too long to edit is refused with a sentence; one that fits is edited, and the view still fits.
  await viewer.choose({ type: 'IconButton', label: 'More for this task' }, 'Edit')
  await drawn(viewer)
  assert.match(viewer.refusals.at(-1)?.sentence ?? '', /too long to edit on the board/)
  await engine.edit('t1', { body: long(7_000) }, owner)
  await drawn(viewer)
  await viewer.choose({ type: 'IconButton', label: 'More for this task' }, 'Edit')
  await drawn(viewer)
  assert.equal(viewer.read('/view/editing'), true)
  assert.ok(size() < 32 * 1024, `${size()} bytes while editing`)

  // The archive's list fits too, and replaces the task in the view.
  for (let i = 0; i < 150; i += 1) {
    const task = await engine.add(ROOT, { title: long(200) }, owner)
    await engine.archive(task.id, true, owner)
  }
  await viewer.press({ type: 'Button', text: 'Cancel' })
  await drawn(viewer)
  await viewer.press({ type: 'IconButton', label: 'Archived tasks' })
  await drawn(viewer)
  assert.equal(viewer.read('/view/task'), undefined)
  assert.ok((viewer.read('/view/archived') as unknown[]).length > 0)
  assert.ok(size() < 32 * 1024, `${size()} bytes with the archive`)
  assert.deepEqual(viewer.errors, [])
})

test('a stored task or feature that names no project is left out, said once, and the board still draws', async () => {
  const first = await board()
  await first.engine.add(ROOT, { title: 'Kept' }, first.owner)
  await first.engine.add(ROOT, { title: 'Lost' }, first.owner)
  await first.engine.addFeature(ROOT, 'Old feature', '')
  await first.settled()
  first.worker.launcher.stop()
  const store = first.fake.services.storage
  const global = Object.fromEntries(store.keys().map((key) => [key, structuredClone(store.peek(key))])) as Record<string, Record<string, unknown>>
  // A record from before the board held every project names none.
  delete global['task.t2']?.project
  delete global['feature.f1']?.project
  const index = global.index as { rows: Array<Record<string, unknown>>; features: Array<Record<string, unknown>> }
  for (const row of index.rows) if (row.id === 't2') delete row.project
  for (const feature of index.features) delete feature.project

  const warned: string[] = []
  const warn = console.warn
  console.warn = (...args: unknown[]) => void warned.push(args.join(' '))
  try {
    const made = await setup({ storage: { global } })
    const viewer = await openSurface(made.fake, { panelId: 'board' })
    await made.settled()
    await viewer.settled()
    assert.deepEqual(cardsIn(viewer, 'triage'), ['Kept'])
    clean(viewer)
    // A new task does not take the id of the one that was left out.
    await made.engine.add(ROOT, { title: 'New' }, made.owner)
    assert.deepEqual((await made.engine.list()).map((row) => row.id).sort(), ['t1', 't3'])
    assert.equal(warned.filter((line) => line.includes('does not say which project')).length, 1)
  } finally {
    console.warn = warn
  }
})

test('the board opens as a list, and the layout that was chosen last is remembered', async () => {
  const { engine, owner, open, drawn } = await board()
  await engine.add(ROOT, { title: 'A' }, owner)
  const one = await open()
  const two = await open()
  assert.equal(one.find({ type: 'Board' })?.props.layout, 'list')
  await one.press({ type: 'Button', text: 'Board' })
  await drawn(one, two)
  assert.equal(one.find({ type: 'Board' })?.props.layout, 'lanes')
  // Another window keeps its own, and a new one opens with the one that was chosen last.
  assert.equal(two.find({ type: 'Board' })?.props.layout, 'list')
  const three = await open()
  assert.equal(three.find({ type: 'Board' })?.props.layout, 'lanes')
  assert.deepEqual(cardsIn(three, 'triage'), ['A'])
  clean(one, two, three)
})

test('a task is started from its row and from its pane, once', async () => {
  const { engine, owner, open, drawn, settled } = await board()
  await engine.add(ROOT, { title: 'From the row' }, owner)
  await engine.add(ROOT, { title: 'From the pane' }, owner)
  const viewer = await open()
  await viewer.choose({ type: 'BoardCard', label: 'From the row' }, 'Start')
  await settled()
  await drawn(viewer)
  assert.equal((await engine.get('t1')).holder?.ownChat, true)
  // An agent works on it now, so its menu no longer offers to start one.
  await assert.rejects(viewer.choose({ type: 'BoardCard', label: 'From the row' }, 'Start'))

  await viewer.press({ type: 'BoardCard', label: 'From the pane' })
  await drawn(viewer)
  await viewer.press({ type: 'Button', text: 'Start' })
  await settled()
  await drawn(viewer)
  assert.equal((await engine.get('t2')).holder?.ownChat, true)
  assert.equal(viewer.find({ type: 'Button', text: 'Start' }), null)
  clean(viewer)
})

test('the settings for agents are in the page before their group is opened, so that every joined machine holds them', async () => {
  const { open } = await board()
  const viewer = await open()
  // What the group holds is not drawn yet, but the page that every machine sends has it.
  assert.equal(viewer.find({ type: 'Switch' }), null)
  const page = JSON.stringify(viewer.tree())
  for (const label of ['Agent for the board’s tasks', 'Agents pick up ready tasks', 'How many agents work at once']) assert.ok(page.includes(label), label)
  clean(viewer)
})

test('how many agents work at once is chosen on the board', async () => {
  const { engine, open, drawn } = await board()
  const viewer = await open()
  await viewer.toggle({ type: 'Collapsible' })
  const most = { type: 'Select', label: 'How many agents work at once' }
  assert.equal(viewer.find(most)?.props.value, '3')
  await viewer.select(most, '5')
  await drawn(viewer)
  assert.equal((await engine.settings()).maxAgents, 5)
  assert.match(String(viewer.read('/view/agentWords')), /5 at a time$/)
  assert.equal(viewer.find(most)?.props.value, '5')
  clean(viewer)
})

test('Start tries again on a task whose last start failed', async () => {
  const { engine, owner, fake, open, drawn, settled, advance } = await board()
  await engine.add(ROOT, { title: 'Try me' }, owner)
  const viewer = await open()
  fake.services.conversations.failNextCreate('conversation_start_failed', 'Could not start the agent')
  await viewer.choose({ type: 'BoardCard', label: 'Try me' }, 'Start')
  await settled()
  await drawn(viewer)
  assert.ok((await engine.get('t1')).launch?.failed)
  await viewer.press({ type: 'BoardCard', label: 'Try me' })
  await drawn(viewer)
  advance(1_000)
  await viewer.press({ type: 'Button', text: 'Start' })
  await settled()
  await drawn(viewer)
  assert.equal((await engine.get('t1')).lane, 'in_progress')
  assert.equal((await engine.get('t1')).holder?.ownChat, true)
  clean(viewer)
})

test('a search narrows the row that is chosen, for its viewer alone, until another row is chosen', async () => {
  const { engine, owner, open, drawn } = await board()
  const feature = await engine.addFeature(ROOT, 'Sign in', '')
  await engine.add(ROOT, { title: 'Fix the Login page', feature: feature.id }, owner)
  await engine.add(ROOT, { title: 'Send an email', feature: feature.id }, owner)
  await engine.add(SITE, { title: 'Login on the site' }, owner)
  const one = await open()
  const two = await open()
  assert.ok(one.find({ type: 'Text', text: 'Sign in' }), 'a Triage card names its feature among every task')
  const field = { type: 'Input', label: 'Search these tasks' }

  await one.type(field, 'login')
  await drawn(one, two)
  assert.deepEqual(cardsIn(one, 'triage'), ['Fix the Login page', 'Login on the site'])
  assert.equal(one.read('/view/counts/triage'), 2)
  assert.deepEqual(cardsIn(two, 'triage'), ['Fix the Login page', 'Send an email', 'Login on the site'])
  // The row stays chosen, which keeps the machines of a joined board on it, and a card still names its project.
  assert.equal(one.nav()?.selected, '*')
  assert.ok(one.find({ type: 'Text', text: 'site' }))

  // A task that is renamed leaves the search.
  await engine.edit('t3', { title: 'Something else' }, owner)
  await drawn(one)
  assert.deepEqual(cardsIn(one, 'triage'), ['Fix the Login page'])

  await one.selectNavRow(featureFilter(feature.id))
  await drawn(one)
  assert.equal(one.valueOf(field), '')
  // The other window still shows every task, and this one does not repeat the name of the feature that it shows.
  assert.equal(one.find({ type: 'Text', text: 'Sign in' }), null)
  assert.ok(two.find({ type: 'Text', text: 'Sign in' }))
  assert.deepEqual(cardsIn(one, 'triage'), ['Fix the Login page', 'Send an email'])
  await one.type(field, 'email')
  await drawn(one)
  assert.deepEqual(cardsIn(one, 'triage'), ['Send an email'])
  await one.type(field, '', { replace: true })
  await drawn(one)
  assert.deepEqual(cardsIn(one, 'triage'), ['Fix the Login page', 'Send an email'])
  clean(one, two)
})

test('the waiting tasks of a feature start with one press, and a search says which of them', async () => {
  const { engine, owner, open, drawn, settled } = await board()
  const feature = await engine.addFeature(ROOT, 'Sign in', '')
  for (const title of ['Login page', 'Login email', 'Logout']) await engine.add(ROOT, { title, feature: feature.id }, owner)
  await engine.add(ROOT, { title: 'Elsewhere' }, owner)
  await engine.setSettings({ maxAgents: 1 })
  const viewer = await open()
  // Every project's tasks are never started together.
  assert.equal(viewer.find({ type: 'Button', text: 'Start 4 tasks' }), null)
  await viewer.selectNavRow(featureFilter(feature.id))
  await drawn(viewer)
  assert.ok(viewer.find({ type: 'Button', text: 'Start 3 tasks' }))
  await viewer.type({ type: 'Input', label: 'Search these tasks' }, 'login')
  await drawn(viewer)
  await viewer.press({ type: 'Button', text: 'Start 2 tasks' })
  await settled()
  await drawn(viewer)
  // One agent works at a time, so the second task waits in Ready for its place.
  assert.equal((await engine.get('t1')).lane, 'in_progress')
  assert.equal((await engine.get('t2')).lane, 'ready')
  assert.ok((await engine.get('t2')).start)
  assert.equal((await engine.get('t3')).lane, 'triage')
  assert.equal((await engine.get('t4')).lane, 'triage')
  assert.equal(viewer.read('/view/startAll'), '')
  clean(viewer)
})

test('a window without the right to create chats cannot start a feature’s tasks', async () => {
  const { engine, owner, fake, drawn, worker } = await board()
  const feature = await engine.addFeature(ROOT, 'Sign in', '')
  for (const title of ['One', 'Two']) await engine.add(ROOT, { title, feature: feature.id }, owner)
  const tablet = await openSurface(fake, {
    panelId: 'board',
    invoker: { clientId: 'tablet', deviceName: 'Tablet', grants: ['extension:read', 'extension:operate'] },
  })
  await tablet.selectNavRow(featureFilter(feature.id))
  await drawn(tablet)
  assert.equal(tablet.find({ type: 'Button', text: 'Start 2 tasks' })?.props.disabled, true)
  worker.door?.door.view(tablet.viewerId).write('/view/canStart', true)
  await tablet.settled()
  await tablet.press({ type: 'Button', text: 'Start 2 tasks' })
  await drawn(tablet)
  assert.match(tablet.refusals.at(-1)?.sentence ?? '', /needs the right to create chats/)
  assert.equal((await engine.get('t1')).lane, 'triage')
})
