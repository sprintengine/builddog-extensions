// The board's door, run on the SDK's fake frame against the worker on its fake
// host: the sidebar lists every project and each project by name, a choice
// filters the board and is remembered, and every change the person makes
// acts on the task's own project. The door's drawing is left out; what it
// draws comes from the state that these tests read.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'

import { doorNavProblem, railIconProblem } from '@builddog/extension-sdk'
import { createFakeFrameHost } from '@builddog/extension-sdk/testing'

import { projectFilter, projectKey } from '../extension/src/board'
import { createDoorClient } from '../extension/src/door/client'
import { createDoorApp, type DoorApp } from '../extension/src/door/app'
import { boardNav } from '../extension/src/door/nav'
import { manifest } from './manifest'
import { ROOT, setup } from './harness'

const SITE = '/Users/dev/projects/site'

async function door(options: Parameters<typeof setup>[0] = {}) {
  const made = await setup({ workspaces: [{ id: 'ws-site', name: 'Site', folderPath: SITE, mode: 'standard' }], ...options })
  const frame = createFakeFrameHost({ manifest, main: made.fake })
  const opened: DoorApp[] = []
  /** Opens the door, as the person does from the rail, and waits for its first read. */
  const open = async () => {
    const studio = frame.studio({ point: 'doors', id: 'board' })
    const app = createDoorApp(studio, {
      schedule: (work) => {
        const timer = setTimeout(work, 0)
        return () => clearTimeout(timer)
      },
    })
    opened.push(app)
    await app.start()
    return app
  }
  const client = createDoorClient(frame.studio({ point: 'doors', id: 'board' }))
  return { ...made, frame, open, client, close: () => {
    for (const app of opened) app.stop()
  } }
}

/** Waits until a condition holds, as the door hears the worker's signal and reads the board again. */
async function until(condition: () => boolean, what: string): Promise<void> {
  for (let tries = 0; tries < 200; tries += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`It did not happen: ${what}`)
}

const titles = (app: DoorApp, lane: string): string[] => app.state.board?.lanes.find((each) => each.id === lane)?.cards.map((card) => card.title) ?? []

test('the door opens on every project, lists each project in the sidebar, and a card says its project', async () => {
  const { engine, owner, open, frame, close } = await door()
  try {
    await engine.add(ROOT, { title: 'App task' }, owner)
    await engine.add(SITE, { title: 'Site task' }, owner)
    const app = await open()
    assert.equal(app.state.board?.filter, '*')
    const nav = frame.nav.board
    assert.ok(nav)
    assert.equal(doorNavProblem(nav), null)
    assert.deepEqual(
      nav.items.map((item) => [item.label, item.detail]),
      [
        ['All projects', '0 of 2 done'],
        ['app', '0 of 1 done'],
        ['site', '0 of 1 done'],
      ],
    )
    assert.equal(nav.selected, '*')
    assert.equal(nav.create, undefined, 'a feature belongs to a project, so every project has no row to make one')
    assert.deepEqual(titles(app, 'triage'), ['App task', 'Site task'])
    assert.deepEqual(
      app.state.board?.lanes.find((lane) => lane.id === 'triage')?.cards.map((card) => card.project),
      ['app', 'site'],
    )
  } finally {
    close()
  }
})

test('a project with no tasks is listed while it is open, and one with tasks stays listed once it closes', async () => {
  const { engine, owner, open, frame, fake, close } = await door()
  try {
    await engine.add(ROOT, { title: 'App task' }, owner)
    const app = await open()
    assert.deepEqual(frame.nav.board?.items.map((item) => item.label), ['All projects', 'app', 'site'])
    fake.services.workspaces.close('ws-site')
    fake.services.workspaces.close('ws-app')
    await app.reload()
    assert.deepEqual(frame.nav.board?.items.map((item) => item.label), ['All projects', 'app'])
  } finally {
    close()
  }
})

test('choosing a project in the sidebar filters the board, shows its features, and is remembered', async () => {
  const { engine, owner, open, frame, close } = await door()
  try {
    const feature = await engine.addFeature(ROOT, 'Search', '')
    await engine.add(ROOT, { title: 'App task' }, owner)
    await engine.add(ROOT, { title: 'Search task', feature: feature.id }, owner)
    await engine.add(SITE, { title: 'Site task' }, owner)
    const app = await open()
    // Features show only under the chosen project.
    assert.ok(!frame.nav.board?.items.some((item) => item.label === 'Search'))

    frame.selectNavRow('board', projectFilter(ROOT))
    await until(() => app.state.board?.filter === projectFilter(ROOT), 'the board shows the project')
    assert.deepEqual(titles(app, 'triage'), ['App task', 'Search task'])
    assert.equal(app.state.board?.lanes[0]?.cards[0]?.project, undefined, 'a card says its project only while every project is shown')
    const nav = frame.nav.board
    assert.deepEqual(
      nav?.items.map((item) => [item.label, item.section ?? '']),
      [
        ['All projects', ''],
        ['app', ''],
        ['Search', 'app'],
        ['site', ''],
      ],
    )
    assert.equal(nav?.create?.label, 'New feature')

    frame.selectNavRow('board', `f:${feature.id}`)
    await until(() => app.state.board?.filter === `f:${feature.id}`, 'the board shows the feature')
    assert.deepEqual(titles(app, 'triage'), ['Search task'])

    // The door opens on the last choice.
    await until(() => frame.calls.filter((call) => call.method === 'worker.operate').length >= 2, 'the choice is remembered')
    const again = await open()
    assert.equal(again.state.board?.filter, `f:${feature.id}`)
  } finally {
    close()
  }
})

test('a task added while every project is shown goes in the project chosen beside the field', async () => {
  const { engine, open, frame, close } = await door()
  try {
    const app = await open()
    // Both projects are open, and the first by name is chosen to begin with.
    assert.equal(app.state.addProject, projectKey(ROOT))
    app.chooseAddProject(projectKey(SITE))
    assert.equal(await app.addTask('From every project'), true)
    const [task] = await engine.list()
    assert.equal(task?.project, SITE)
    assert.deepEqual(titles(app, 'triage'), ['From every project'])

    // While a project or a feature is shown, a task goes in it.
    const feature = await engine.addFeature(ROOT, 'Search', '')
    await app.select(`f:${feature.id}`)
    assert.equal(await app.addTask('In the feature'), true)
    const added = (await engine.list()).find((row) => row.title === 'In the feature')
    assert.equal(added?.project, ROOT)
    assert.equal(added?.featureId, feature.id)

    // A task names no project but a known one.
    const refused = await createDoorClient(frame.studio({ point: 'doors', id: 'board' })).operate('task.add', { title: 'Nowhere', project: 'nothing' })
    assert.deepEqual(refused, { ok: false, code: 'not_allowed', message: 'Choose the project that the task goes in.' })
  } finally {
    close()
  }
})

test('the sidebar’s row for a new feature asks for its name, and the door shows the feature', async () => {
  const { engine, open, frame, close } = await door()
  try {
    const app = await open()
    await app.select(projectFilter(SITE))
    frame.pressNavCreate('board')
    await until(() => app.state.dialog?.kind === 'feature', 'the dialog opens')
    assert.equal(await app.addFeature('Checkout'), true)
    const [feature] = await engine.features(SITE)
    assert.equal(feature?.name, 'Checkout')
    assert.equal(app.state.board?.filter, `f:${feature?.id}`)
    assert.equal(app.state.dialog, null)
    assert.ok(frame.nav.board?.items.some((item) => item.label === 'Checkout' && item.section === 'site'))
  } finally {
    close()
  }
})

test('a card moves to its lane and place, and a refused move is told in a toast', async () => {
  const { engine, owner, open, frame, close } = await door()
  try {
    await engine.add(ROOT, { title: 'A' }, owner)
    await engine.add(SITE, { title: 'B' }, owner)
    await engine.add(ROOT, { title: 'C' }, owner)
    const app = await open()
    await app.move('t3', 'triage', { before: 't1' }, 'triage')
    assert.deepEqual(titles(app, 'triage'), ['C', 'A', 'B'])
    await app.move('t2', 'done', {}, 'triage')
    assert.deepEqual(titles(app, 'done'), ['B'])
    assert.equal((await engine.get('t2')).lane, 'done')

    // The task moved on before the person moved it.
    await engine.move('t1', 'in_progress', undefined, owner)
    await app.move('t1', 'ready', {}, 'triage')
    assert.equal(frame.toasts.at(-1)?.message, 'Task t1 is in In progress now, so it was not moved.')
    assert.equal((await engine.get('t1')).lane, 'in_progress')
    assert.deepEqual(titles(app, 'in_progress'), ['A'])
  } finally {
    close()
  }
})

test('a change that an agent makes reaches an open door', async () => {
  const { engine, owner, open, close } = await door()
  try {
    const app = await open()
    await engine.add(SITE, { title: 'From an agent' }, owner)
    await until(() => titles(app, 'triage').includes('From an agent'), 'the door reads the board again')
  } finally {
    close()
  }
})

test('a task is read, answered, noted, linked, edited and deleted from its drawer', async () => {
  const { engine, owner, open, frame, close } = await door()
  try {
    await engine.add(SITE, { title: 'Review me', body: '# Plan\n\nDo **this**.' }, owner)
    await engine.move('t1', 'in_progress', undefined, owner)
    await engine.review('t1', 'Is the plan right?', owner)
    const app = await open()
    await app.openTask('t1')
    const drawer = () => (app.state.drawer?.kind === 'task' ? app.state.drawer : null)
    assert.equal(drawer()?.detail?.project, 'site')
    assert.equal(drawer()?.detail?.review, 'Is the plan right?')
    assert.equal(drawer()?.detail?.inReview, true)

    assert.equal(await app.note('t1', 'Looked at it.'), true)
    assert.equal(drawer()?.detail?.notes[0]?.text, 'Looked at it.')
    assert.equal(await app.link('t1', 'https://github.com/team/site/pull/7'), true)
    assert.deepEqual(drawer()?.detail?.links.map((link) => [link.icon, link.text]), [['pull-request', 'Pull request #7']])

    // No chat holds it, so it goes back to Ready with the note, and the drawer says so.
    assert.equal(await app.sendBack('t1', 'Split it in two.'), true)
    assert.match(drawer()?.notice ?? '', /went back to Ready/)
    assert.equal((await engine.get('t1')).lane, 'ready')

    await app.editStart('t1')
    assert.equal(drawer()?.edit?.body, '# Plan\n\nDo **this**.')
    assert.equal(await app.editSave('Reviewed', 'Done **that**.'), true)
    assert.equal(drawer()?.edit, null)
    assert.equal(drawer()?.detail?.title, 'Reviewed')
    assert.equal((await engine.get('t1')).project, SITE)

    await app.archive('t1', true)
    assert.equal(drawer()?.detail?.archived, true)
    app.askDelete('t1', 'Reviewed')
    await app.confirmDelete()
    assert.equal(app.state.drawer, null)
    assert.deepEqual(await engine.list({ includeArchived: true }), [])
    assert.deepEqual(frame.toasts, [])
  } finally {
    close()
  }
})

test('the archive lists the shown filter’s archived tasks, and a task opens from it', async () => {
  const { engine, owner, open, close } = await door()
  try {
    await engine.add(ROOT, { title: 'Old app task' }, owner)
    await engine.add(SITE, { title: 'Old site task' }, owner)
    await engine.archive('t1', true, owner)
    await engine.archive('t2', true, owner)
    const app = await open()
    await app.openArchive()
    const rows = () => (app.state.drawer?.kind === 'archive' ? app.state.drawer.rows.map((row) => [row.title, row.project]) : [])
    assert.deepEqual(rows().sort(), [
      ['Old app task', 'app'],
      ['Old site task', 'site'],
    ])
    await app.select(projectFilter(SITE))
    await app.openArchive()
    assert.deepEqual(rows(), [['Old site task', 'site']])
    await app.openTask('t2')
    await app.archive('t2', false)
    assert.equal((await engine.get('t2')).archived, false)
  } finally {
    close()
  }
})

test('the board’s agent and its switch are set from the door, and the agents come from BuildDog', async () => {
  const { engine, open, close } = await door({ boardCli: null })
  try {
    const app = await open()
    assert.ok(app.state.agents.some((agent) => agent.id === 'claude-code'))
    assert.equal(app.state.board?.settings.cli, undefined)
    await app.setBoardAgent('codex', '')
    await app.setPickUp(true)
    assert.equal(app.state.board?.settings.cli, 'codex')
    assert.equal(app.state.board?.settings.pickUp, true)
    assert.equal((await engine.settings()).pickUpReady, true)
    // Without an agent the board picks up nothing, so choosing none turns the switch off too.
    await app.setBoardAgent('', '')
    assert.equal(app.state.board?.settings.cli, undefined)
    assert.equal(app.state.board?.settings.pickUp, false)
    assert.equal((await engine.settings()).pickUpReady, false)
  } finally {
    close()
  }
})

test('a Ready task of a project with no workspace open starts in a workspace that the board opens', async () => {
  const { engine, owner, fake, chats, settled, close } = await door()
  try {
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
  } finally {
    close()
  }
})

test('a project whose folder is gone waits, and says why once', async () => {
  const { engine, owner, fake, chats, settled, close } = await door({ exists: (folder) => folder !== SITE })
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
    close()
  }
})

test('every answer fits in one frame message with every field at its longest', async () => {
  const { engine, owner, client, close } = await door()
  try {
    const long = (length: number) => '"\\<'.repeat(Math.ceil(length / 3)).slice(0, length)
    for (let i = 0; i < 260; i += 1) await engine.add(i % 2 ? ROOT : SITE, { title: long(200), body: long(200) }, owner)
    await engine.add(ROOT, { title: long(200), body: long(100_000) }, owner)
    for (let i = 0; i < 10; i += 1) {
      await engine.link('t261', { kind: 'pull_request', url: `https://github.com/team/${'r'.repeat(240)}/pull/${i + 1}`, title: long(200) }, owner)
    }
    for (let i = 0; i < 10; i += 1) await engine.link('t261', { kind: 'other', url: `https://example.com/${i}/${'p'.repeat(1_950)}`, title: long(200) }, owner)
    for (let i = 0; i < 150; i += 1) await engine.note('t261', long(4_000), owner)
    for (let i = 1; i <= 150; i += 1) await engine.archive(`t${i}`, true, owner)
    const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value))

    const board = await client.read('board.get', { filter: '*' })
    assert.ok(board.ok)
    assert.ok(size(board.value) < 60 * 1024, `the board is ${size(board.value)} bytes`)
    const triage = board.value.lanes.find((lane) => lane.id === 'triage')
    assert.equal(triage?.count, 111)
    assert.ok((triage?.cards.length ?? 0) < 111, 'a full lane is cut, and says how many it holds')

    const detail = await client.read('task.get', { id: 't261' })
    assert.ok(detail.ok)
    assert.ok(size(detail.value) < 60 * 1024, `the task is ${size(detail.value)} bytes`)
    assert.ok(detail.value.hiddenNotes)

    const archive = await client.read('archive.list', { filter: '*' })
    assert.ok(archive.ok)
    assert.ok(size(archive.value) < 60 * 1024, `the archive is ${size(archive.value)} bytes`)

    const edit = await client.read('task.edit-start', { id: 't261' })
    assert.equal(edit.ok, false)
    assert.match(edit.ok ? '' : edit.message, /too long to edit on the board/)
  } finally {
    close()
  }
})

test('the sidebar’s list is one that the window takes, however many projects there are', () => {
  const filters = [
    { key: '*', project: '', name: 'All projects', words: 'No tasks yet', feature: false },
    ...Array.from({ length: 1_200 }, (_, at) => ({ key: `p:${at}`, project: String(at), name: `Project ${at}`, words: 'No tasks yet', feature: false })),
  ]
  const nav = boardNav(filters, 'p:3')
  assert.equal(doorNavProblem(nav), null)
  assert.equal(nav.selected, 'p:3')
  assert.equal(nav.create?.label, 'New feature')
})

test('Sprint Engine is a door with a glyph on the rail and the sidebar, and no panel', () => {
  const doors = manifest.contributes?.doors ?? []
  assert.deepEqual(
    doors.map((each) => [each.id, each.title, each.sidebar, each.railIcon]),
    [['board', 'Sprint Engine', true, 'assets/sprint-engine.svg']],
  )
  assert.deepEqual(manifest.contributes?.panels ?? [], [])
  const svg = readFileSync(new URL('../extension/assets/sprint-engine.svg', import.meta.url), 'utf8')
  assert.equal(railIconProblem(svg), null)
  assert.ok(Buffer.byteLength(svg) <= 32 * 1024)
})

test('the door makes no form, which its frame may not submit, so Enter confirms each field itself', () => {
  const dir = new URL('../extension/src/door/', import.meta.url)
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(new URL(file, dir), 'utf8')
    assert.doesNotMatch(source, /make\('form'|createElement\('form'\)|'submit'|type: 'submit'/u, file)
  }
})

test('a change is tried again only when the frame’s limit refused it, and a read whenever it may help', async () => {
  const tries = { read: 0, operate: 0 }
  let refusal = 'timeout'
  const studio = {
    methods: () => ({
      read: async () => {
        tries.read += 1
        return tries.read < 3 ? { ok: false as const, code: 'timeout', message: 'Slow.' } : { ok: true as const, result: {} }
      },
      operate: async () => {
        tries.operate += 1
        return { ok: false as const, code: refusal, message: 'No.' }
      },
    }),
  }
  const client = createDoorClient(studio as never, { sleep: async () => {} })
  assert.equal((await client.read('agents.list', {})).ok, true)
  assert.equal(tries.read, 3)
  // A change whose answer timed out may have been made, so it is not sent again.
  assert.deepEqual(await client.operate('task.add', { title: 'Once', project: 'p' }), { ok: false, code: 'timeout', message: 'No.' })
  assert.equal(tries.operate, 1)
  refusal = 'unavailable'
  await client.operate('task.note', { id: 't1', text: 'Once' })
  assert.equal(tries.operate, 2)
  refusal = 'rate_limited'
  await client.operate('task.note', { id: 't1', text: 'Again' })
  assert.equal(tries.operate, 6, 'a change that the frame’s limit refused is tried again')
})

test('a link opens in the browser and a chat comes forward, and the door says when either cannot', async () => {
  const calls: Array<[string, unknown]> = []
  const toasts: string[] = []
  const answers: Record<string, unknown> = { 'links.open': { opened: true }, 'tabs.focus': { focused: true } }
  const studio = {
    methods: () => ({ read: async () => ({ ok: true, result: {} }), operate: async () => ({ ok: true, result: {} }) }),
    host: {
      has: () => true,
      call: async (method: string, params: unknown) => {
        if (method === 'toast') {
          toasts.push((params as { message: string }).message)
          return {}
        }
        calls.push([method, params])
        return answers[method]
      },
    },
    on: () => ({ dispose() {} }),
  }
  const app = createDoorApp(studio as never)
  await app.openLink('https://github.com/team/site/pull/7')
  await app.openChat({ workspaceId: 'ws-app', agentId: 'a1' })
  assert.deepEqual(calls, [
    ['links.open', { url: 'https://github.com/team/site/pull/7' }],
    ['tabs.focus', { workspaceId: 'ws-app', kind: 'chat', id: 'a1' }],
  ])
  assert.deepEqual(toasts, [])
  answers['links.open'] = { opened: false }
  answers['tabs.focus'] = { focused: false }
  await app.openLink('https://example.com/mock-up')
  await app.openChat({ workspaceId: 'ws-app', agentId: 'a1' })
  assert.deepEqual(toasts, ['That link could not be opened.', 'That chat cannot be opened here.'])
})
