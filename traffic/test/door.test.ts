import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createFakeMainHost, openSurface, type OpenedSurface } from '@builddog/extension-sdk/testing'

import { createDoor } from '../extension/src/door'
import type { News } from '../extension/src/reader'
import { manifest } from './manifest'
import { app, row, traffic, usage } from './readings'

async function setup() {
  let clock = Date.UTC(2026, 0, 5, 12)
  let hear: ((news: News) => void) | null = null
  let started = 0
  const { door, halt } = createDoor({
    name: Promise.resolve('Studio Mac'),
    now: () => new Date(clock),
    read: (onNews) => {
      started += 1
      hear = onNews
      return () => {
        hear = null
      }
    },
  })
  const fake = createFakeMainHost({ manifest })
  fake.host.registerPanels([door])
  const open = () => openSurface(fake, { panelId: 'traffic' })
  const view = await open()
  await new Promise((resolve) => setImmediate(resolve))
  const tell = async (news: News, ...views: OpenedSurface[]) => {
    clock += 2000
    hear?.(news)
    for (const each of [view, ...views]) await each.settled()
  }
  return { fake, view, open, tell, halt, reading: () => hear !== null, started: () => started, wait: (ms: number) => (clock += ms) }
}

const APPS = [app('Browser', 0.1, 2e9), app('Editor', 0.3, 1e9), app('Mail', 0, 3e8), app('Music', 0.01, 2e8)]
const pick = async (view: OpenedSurface, ...keys: string[]) => view.selectRows({ type: 'Table' }, keys)
const titles = (view: OpenedSurface) => view.findAll({ type: 'Chart' }).map((chart) => chart.props.label)

test('the card says how the machine is, and what needs attention', async () => {
  const { view, tell } = await setup()
  assert.ok(view.find({ type: 'Text', text: 'Reading this computer…' }))
  await tell({ traffic: traffic([row()]) })
  const first = usage(APPS, 0)
  await tell({ usage: { ...first, everything: { ...first.everything, history: [] } } })
  assert.ok(view.find({ type: 'Text', text: 'Reading this computer…' }), 'the first reading has no processor use')
  await tell({ usage: usage(APPS) })
  assert.ok(view.find({ type: 'Heading', text: 'Studio Mac' }))
  assert.ok(view.find({ type: 'Text', text: 'macOS 26.2, up 2 hours' }))
  assert.deepEqual(
    (view.read('/machines') as Array<{ bars: Array<{ [key: string]: string }> }>)[0]?.bars.map((bar) => [bar.name, bar.amount, bar.width, bar.fill]),
    [['CPU', '20%', '20%', 'neutral'], ['GPU', '10%', '10%', 'neutral'], ['Memory', '8.0 GB of 16 GB', '50%', 'neutral'], ['Disk', '5.0 GB free', '95%', 'warning']],
  )
  assert.ok(view.find({ type: 'Text', text: '↓ 3.0 KB/s ↑ 1.0 KB/s' }))
  assert.ok(view.find({ type: 'Text', text: 'The disk is almost full' }))
  assert.deepEqual(view.errors, [])
})

test("pressing a machine's name shows its apps, busiest first, and the machine's own traffic", async () => {
  const { view, tell } = await setup()
  await tell({ traffic: traffic([row(), row({ kind: 2, remote: 'build-box', process: 'ssh', app: 'Terminal', port: 22 })]) })
  await tell({ usage: usage(APPS) })
  await view.press({ type: 'ListItem' })
  assert.equal(view.read('/view/nav/selected'), 'apps')
  assert.deepEqual((view.read('/view/page/rows') as Array<{ key: string }>).map((each) => each.key), ['Editor', 'Browser', 'Music', 'Mail'])
  assert.deepEqual(titles(view), ['CPU 20%', 'GPU 10%', 'Memory 8.0 GB', 'Network 4.0 KB/s'])
  const [whole] = view.read('/view/page/details') as Array<{ title: string; traffic: Array<{ label: string }> }>
  assert.equal(whole?.title, 'Studio Mac')
  assert.deepEqual(whole?.traffic.map((kind) => kind.label), ['Web', 'SSH'])
  await view.sort({ type: 'Table' }, 'app')
  assert.deepEqual((view.read('/view/page/rows') as Array<{ key: string }>).map((each) => each.key), ['Browser', 'Editor', 'Mail', 'Music'])
  assert.deepEqual(view.errors, [])
})

test('a machine that cannot read its graphics chip shows no GPU', async () => {
  const { view, tell } = await setup()
  await tell({ usage: { ...usage(APPS), withoutGpu: true } })
  assert.equal(view.find({ type: 'Text', text: 'GPU' }), null)
  await view.press({ type: 'ListItem' })
  assert.deepEqual(titles(view), ['CPU 20%', 'Memory 8.0 GB', 'Network 0 B/s'])
  assert.deepEqual((view.read('/view/page/columns') as Array<{ key: string }>).map((column) => column.key), ['app', 'cpu', 'memory', 'network'])
  assert.deepEqual(view.errors, [])
})

test('two picked apps share each chart, and stand side by side among all machines', async () => {
  const { view, tell } = await setup()
  await tell({ usage: usage(APPS) })
  await view.selectNavRow('apps')
  await pick(view, 'Browser', 'Editor')
  assert.deepEqual(titles(view), ['CPU', 'GPU', 'Memory', 'Network'])
  const [cpu] = view.findAll({ type: 'Chart' })
  assert.deepEqual((cpu?.props.series ?? []) as unknown[], [{ key: 'v0', label: 'Browser 10%' }, { key: 'v1', label: 'Editor 30%' }])
  await view.selectNavRow('*')
  assert.deepEqual((view.read('/view/page/compared') as Array<{ app: string }>).map((each) => each.app), ['Browser', 'Editor'])
  await view.press({ type: 'IconButton', label: 'Remove Browser on Studio Mac' })
  await view.selectNavRow('apps')
  assert.deepEqual(view.read('/view/picked'), ['Editor'])
  assert.deepEqual(view.errors, [])
})

test('a fourth app is refused in words, and the three stay', async () => {
  const { view, tell } = await setup()
  await tell({ usage: usage(APPS) })
  await view.selectNavRow('apps')
  await pick(view, 'Browser', 'Editor', 'Mail')
  await pick(view, 'Browser', 'Editor', 'Mail', 'Music')
  assert.deepEqual(view.refusals.map((each) => each.sentence), ['You can compare 3 apps at a time. Clear one first.'])
  assert.deepEqual(view.read('/view/picked'), ['Browser', 'Editor', 'Mail'])
})

test('each viewer has its own page, and a new chart point comes with every third reading', async () => {
  const { view, open, tell } = await setup()
  const other = await open()
  await view.selectNavRow('apps')
  for (let i = 0; i < 7; i++) await tell({ usage: usage([app('Editor', i / 10, 1e9)], 0.3) }, other)
  await pick(view, 'Editor')
  const [cpu] = view.read('/view/page/charts') as Array<{ points: Array<{ v0: number }> }>
  assert.deepEqual(cpu?.points.map((point) => point.v0), [10, 40, 60])
  assert.deepEqual(other.read('/view/page/charts'), [])
})

test('measuring stops half a minute after the last viewer leaves, and starts again for the next', async () => {
  const { view, open, tell, wait, reading, started } = await setup()
  await tell({ usage: usage(APPS) })
  await view.close()
  await tell({ usage: usage(APPS) })
  assert.ok(reading())
  wait(30_000)
  await tell({ usage: usage(APPS) })
  assert.ok(!reading())
  const again = await open()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(started(), 2)
  await again.close()
})

test('a page that is opened again later does not show old readings', async () => {
  const { view, open, tell, wait } = await setup()
  await tell({ usage: usage(APPS) })
  await view.close()
  await tell({ usage: usage(APPS) })
  wait(30_000)
  await tell({ usage: usage(APPS) })
  wait(3 * 3_600_000)
  const again = await open()
  assert.ok(again.find({ type: 'Text', text: 'Reading this computer…' }))
  assert.equal(again.find({ type: 'Text', text: 'CPU' }), null)
})

test('a picked app that quits keeps a row until it is cleared', async () => {
  const { view, tell } = await setup()
  await tell({ usage: usage(APPS) })
  await view.press({ type: 'ListItem' })
  await pick(view, 'Browser')
  await tell({ usage: usage(APPS.filter((each) => each.id !== 'Browser')) })
  const keys = () => (view.read('/view/page/rows') as Array<{ key: string }>).map((each) => each.key)
  assert.deepEqual(keys(), ['Browser', 'Editor', 'Music', 'Mail'])
  await pick(view, 'Browser', 'Editor')
  assert.deepEqual(view.read('/view/picked'), ['Browser', 'Editor'])
  await pick(view)
  assert.deepEqual(view.read('/view/picked'), [])
  assert.deepEqual(keys(), ['Editor', 'Music', 'Mail'])
  assert.deepEqual(view.errors, [])
})

test('a problem is said on the card and above the apps, until readings come back', async () => {
  const { view, tell } = await setup()
  await tell({ usage: usage(APPS) })
  await tell({ problem: 'It stopped.' })
  assert.ok(view.find({ type: 'Text', text: 'It stopped.' }))
  await view.selectNavRow('apps')
  assert.ok(view.find({ type: 'Text', text: 'It stopped.' }))
  await tell({ usage: usage(APPS) })
  assert.equal(view.find({ type: 'Text', text: 'It stopped.' }), null)
  assert.ok(view.find({ type: 'Table' }))
})

test('a very busy machine still fits in what a viewer may be sent', async () => {
  const { view, tell } = await setup()
  const names = Array.from({ length: 150 }, (_, i) => `An app with quite a long name, number ${i}`)
  const busy = names.map((id, i) =>
    app(id, i / 1000, 1e8, {
      processes: Array.from({ length: 30 }, (_, n) => ({
        name: `Helper process number ${n}`, count: 30, load: { cpu: 0.1, gpu: 0.1, memory: 1e8 },
        members: Array.from({ length: 30 }, (_, pid) => ({ pid: n * 100 + pid, started: 8e8, load: { cpu: 0.1, gpu: 0.1, memory: 1e8 }, work: [{ name: 'running its code', cpu: 0.1 }] })),
      })),
    }),
  )
  const rows = names.slice(-3).flatMap((id) => Array.from({ length: 90 }, (_, i) => row({ app: id, kind: i % 9, remote: `host-${i}.a-long-name.example.com` })))
  await view.selectNavRow('apps')
  await tell({ traffic: traffic(rows) })
  for (let i = 0; i < 160; i++) await tell({ usage: usage(busy) })
  await pick(view, ...names.slice(-3))
  assert.equal((view.read('/view/page/details') as unknown[]).length, 3)
  assert.ok((view.read('/view/page/rows') as unknown[]).length >= 20)
  await view.selectNavRow('*')
  assert.equal((view.read('/view/page/compared') as unknown[]).length, 3)
  assert.deepEqual(view.errors, [])
})
