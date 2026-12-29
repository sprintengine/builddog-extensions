import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { Counters, kindOf, type Line, lookUp, roleOf } from '../extension/src/counters'
import { type News, programFor, readThisMachine } from '../extension/src/reader'

const file = (path: string) => fileURLToPath(new URL(`../extension/${path}`, import.meta.url))
const HERE = '192.0.2.200'

const line = (more: Partial<Line> = {}): Line => ({
  cores: 4, memoryTotal: 16e9, memoryUsed: 8e9, cpu: 0.5, net: [0, 0],
  health: { system: 'Linux', uptime: 60, disks: [], lowOnMemory: false, hot: false },
  names: {}, totals: {}, sockets: [], listening: {}, procs: [], ...more,
})
const proc = (pid: number, app: string, seconds: number, args?: string[]) => ({ pid, app, label: app, seconds, memory: 1e6, started: 1.7e9, ...(args ? { args } : {}) })
const socket = (down: number, up: number, more = {}) => ({ pid: 7, proto: 'tcp', local: HERE, lport: 50000, remote: '192.0.2.1', rport: 443, down, up, ...more })

test('processor use is the share of the whole machine since the line before', () => {
  const counters = new Counters((address) => address)
  const first = counters.read(line({ procs: [proc(7, 'Browser', 10, ['--type=renderer']), proc(8, 'Browser', 5, ['--type=renderer'])] }), 100)
  assert.deepEqual(first.usage?.everything.history, [])
  assert.equal(first.usage?.withoutGpu, true)
  const { usage } = counters.read(line({ procs: [proc(7, 'Browser', 14, ['--type=renderer']), proc(8, 'Browser', 5, ['--type=renderer'])] }), 102)
  assert.equal(usage?.apps[0]?.load.cpu, 0.5)
  assert.deepEqual(usage?.apps[0]?.processes.map((each) => [each.name, each.count, each.members.length]), [['Windows and tabs', 2, 2]])
  // The process id was used again, so its new counter is not compared with the old one.
  const again = counters.read(line({ gpu: 0.25, procs: [proc(7, 'Editor', 1)] }), 104)
  assert.equal(again.usage?.apps[0]?.load.cpu, 0)
  assert.equal(again.usage?.withoutGpu, undefined)
})

test('traffic counts from the first line on, without what stays inside the machine', () => {
  const counters = new Counters((address) => address)
  const inside = (down: number) => socket(down, 0, { local: '127.0.0.1', remote: '127.0.0.1', lport: 50001 })
  const read = (down: number, up: number, at: number, sockets = [socket(down, up), inside(at)]) =>
    counters.read(line({ net: [down, up], procs: [proc(7, 'Browser', 0)], totals: { 7: [down + at, up] }, sockets }), at).traffic
  assert.deepEqual(read(5000, 500, 100)?.everything.rows, [])
  const next = read(9000, 700, 102)
  assert.deepEqual(next?.everything.rows.map((row) => [row.remote, row.kind, row.open, row.bytes]), [['192.0.2.1', 0, 1, { down: 4000, up: 200 }]])
  assert.deepEqual(next?.everything.rate, { down: 2000, up: 100 })
  assert.deepEqual(next?.apps[0]?.rate, { down: 2000, up: 100 })
  const closed = read(9000, 700, 104, [])
  assert.deepEqual(closed?.everything.rows.map((row) => [row.remote, row.open]), [['192.0.2.1', 0]])
})

test('ports, arguments and addresses are put into words', async () => {
  assert.deepEqual([kindOf(443, 'curl'), kindOf(9999, 'ssh'), kindOf(5432, 'node'), kindOf(9999, 'node')], [0, 2, 4, 8])
  assert.deepEqual([roleOf(['--type=gpu-process']), roleOf(['--type=utility', '--utility-sub-type=network.mojom.X']), roleOf(['server.js'])], ['Drawing', 'Network', undefined])
  let asked = 0
  const name = lookUp(async (address) => {
    asked += 1
    if (address === '192.0.2.2') throw new Error('no name')
    return ['host.1e100.net']
  })
  assert.deepEqual([name('192.0.2.1'), name('192.0.2.2'), name('224.0.0.251')], ['192.0.2.1', '192.0.2.2', 'Devices on your network'])
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual([name('192.0.2.1'), name('192.0.2.2'), asked], ['Google', '192.0.2.2', 2])
})

test('thousands of addresses are each looked up once, a few at a time', async () => {
  let asked = 0
  let open = 0
  let most = 0
  const name = lookUp(async (address) => {
    asked += 1
    open += 1
    most = Math.max(most, open)
    await Promise.resolve()
    open -= 1
    return [`host-${address}`]
  })
  const addresses = Array.from({ length: 5000 }, (_, i) => `2001:db8::${i}`)
  for (const address of addresses) name(address)
  while (asked < addresses.length) await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(addresses.every((address) => name(address) === `host-${address}`))
  assert.deepEqual([asked, most], [5000, 4])
})

test('each kind of machine has its own program, and others are told so', () => {
  const name = (platform: string, arch = 'x64') => {
    const program = programFor(platform, arch, file)
    return typeof program === 'string' ? program : program.command
  }
  assert.deepEqual([name('darwin', 'arm64'), name('linux'), name('win32')], [file('bin/traffic-log'), 'python3', 'powershell.exe'])
  assert.match(name('darwin'), /Apple silicon/)
  assert.match(name('freebsd'), /not this computer/)
})

test('a command that is missing is named', async () => {
  const program = programFor('linux', 'x64', file)
  assert.ok(typeof program !== 'string')
  const news = await new Promise<News>((resolve) => {
    const stop = readThisMachine({ ...program, command: 'no-such-python' })((each) => {
      stop()
      resolve(each)
    })
  })
  assert.match(news.problem ?? '', /Install python3/)
})

const live = process.platform === 'win32' || (process.platform === 'linux' && spawnSync('python3', ['--version']).status === 0)
test('the program for Linux or Windows measures the machine that runs this test', { skip: !live && 'needs Windows, or Linux with python3', timeout: 60_000 }, async () => {
  const heard: News[] = []
  await new Promise<void>((resolve) => {
    const stop = readThisMachine(programFor(process.platform, process.arch, file))((news) => {
      heard.push(news)
      if (!news.problem && heard.length < 3) return
      stop()
      resolve()
    })
  })
  const { usage, problem } = heard.at(-1) ?? {}
  assert.equal(problem, undefined)
  assert.ok(usage && usage.totalMemory > 0 && usage.everything.load.memory > 0)
  assert.ok(usage.apps.some((app) => app.load.cpu > 0), 'some app used the processor')
  assert.ok((usage.health?.disks.length ?? 0) > 0)
  assert.equal(usage.withoutGpu ?? false, process.platform === 'linux')
})
