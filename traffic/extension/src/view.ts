// Turns readings into what the layout draws. Everything here is plain data.

import { arrows, downAndUp, duration, memory, percent, size, speed, wholeSize } from './format'
import type { History, Point } from './history'
import { WHOLE } from './history'
import type { AppTraffic, Bytes, Connection, Member, ProcessGroup, Traffic, Usage } from './reader'

type Json = string | number | boolean | Json[] | { [key: string]: Json }
export type Item = { [key: string]: Json }

const NOTHING: Bytes = { down: 0, up: 0 }
const total = (bytes: Bytes): number => bytes.down + bytes.up
const round = (value: number, places = 1): number => Number(value.toFixed(places))

// ── A machine's card ────────────────────────────────────────────────────────

/** Things that need attention. The Traffic Mac app warns about the same ones. */
function warnings(usage: Usage, busy: boolean): string[] {
  const list = (usage.health?.disks ?? [])
    .filter((disk) => disk.total > 0 && disk.free / disk.total < 0.1)
    .map((disk) => (disk.name === 'Disk' ? 'The disk is almost full' : `${disk.name} is almost full`))
  if (usage.health?.lowOnMemory) list.push('Short of memory')
  if (usage.health?.hot) list.push('Running hot')
  if (busy) list.push('The processor has been busy for over a minute')
  return list
}

/** The whole machine at a glance. `busy` says that its processor has been working hard for over a minute. */
export function card(name: string, usage: Usage | undefined, traffic: Traffic | undefined, problem: string | undefined, busy: boolean): Item {
  if (!usage) return { id: 'this', name, about: problem ?? 'Reading this computer…' }
  const { load } = usage.everything
  const full = Math.max(1, usage.totalMemory)
  const bar = (id: string, name: string, amount: string, part: number): Item => ({
    id,
    name,
    amount,
    width: `${Math.round(Math.min(1, Math.max(0, part)) * 100)}%`,
    fill: part > 0.9 ? 'warning' : 'neutral',
  })
  return {
    id: 'this',
    name,
    ...(usage.health ? { about: `${usage.health.system}, up ${duration(usage.health.uptime)}` } : {}),
    bars: [
      bar('cpu', 'CPU', percent(load.cpu), load.cpu),
      ...(usage.withoutGpu ? [] : [bar('gpu', 'GPU', percent(load.gpu), load.gpu)]),
      bar('memory', 'Memory', `${memory(load.memory)} of ${wholeSize(usage.totalMemory)}`, load.memory / full),
      ...(usage.health?.disks ?? []).map((disk) => bar(`disk ${disk.name}`, disk.name, `${size(disk.free)} free`, 1 - disk.free / Math.max(1, disk.total))),
    ],
    networkName: 'Network',
    network: arrows(traffic?.everything.rate ?? NOTHING, speed),
    warnings: warnings(usage, busy).map((text) => ({ id: text, text })),
  }
}

// ── The apps ────────────────────────────────────────────────────────────────

export const SORTS = ['app', 'cpu', 'gpu', 'memory', 'network'] as const
/** The apps table's columns. A machine that can't tell how busy its graphics chip is has no GPU column. */
export const columns = (usage: Usage): Item[] => [
  { key: 'app', label: 'App', sortable: true },
  { key: 'cpu', label: 'CPU', align: 'end', sortable: true },
  ...(usage.withoutGpu ? [] : [{ key: 'gpu', label: 'GPU', align: 'end', sortable: true, hideBelow: 'md' }]),
  { key: 'memory', label: 'Memory', align: 'end', sortable: true },
  { key: 'network', label: 'Network', align: 'end', sortable: true, hideBelow: 'sm' },
]
export type Sort = { column: (typeof SORTS)[number]; direction: 'asc' | 'desc' }

/** A picked app that has quit. It keeps a row, so that it can be cleared. */
export const gone = (app: string): Item => ({ key: app, cells: { app: `${app}, not running`, cpu: '', gpu: '', memory: '', network: '' } })

export function rows(usage: Usage, traffic: Traffic | undefined, sort: Sort): Item[] {
  const rates = new Map((traffic?.apps ?? []).map((app) => [app.id, app.rate]))
  const value = (app: Usage['apps'][number]): number =>
    sort.column === 'network' ? total(rates.get(app.id) ?? NOTHING) : sort.column === 'app' ? 0 : app.load[sort.column]
  const way = sort.direction === 'asc' ? 1 : -1
  return [...usage.apps]
    .sort((a, b) => way * (sort.column === 'app' ? a.id.localeCompare(b.id) : value(a) - value(b)) || a.id.localeCompare(b.id))
    .map((app) => ({
      key: app.id,
      cells: {
        app: app.id,
        cpu: percent(app.load.cpu),
        gpu: percent(app.load.gpu),
        memory: memory(app.load.memory),
        network: speed(total(rates.get(app.id) ?? NOTHING)),
      },
    }))
}

/** A chart for each measure, with a line for each app. The whole machine is the app with no name. */
export function charts(apps: readonly string[], history: History, withoutGpu = false): Item[] {
  const lines = apps.map((id) => history.of(id))
  const alone = apps.length === 1
  const measure = (id: string, name: string, unit: string, value: (p: Point) => number, text: (p: Point) => string): Item => {
    const now = (i: number): string => {
      const last = lines[i]?.at(-1)
      return last ? text(last.point) : ''
    }
    return {
      id,
      name,
      title: alone ? `${name} ${now(0)}`.trim() : name,
      ...(alone ? { now: now(0) } : {}),
      // Several filled shapes would hide each other.
      kind: alone ? 'area' : 'line',
      unit,
      series: apps.map((app, i) => ({ key: `v${i}`, label: alone ? name : `${app} ${now(i)}`.trim() })),
      points: (lines[0] ?? []).map(({ at }, n) => ({
        at,
        ...Object.fromEntries(lines.map((line, i) => [`v${i}`, round(value(line[n]?.point ?? (line[0] as { point: Point }).point))])),
      })),
    }
  }
  return [
    measure('cpu', 'CPU', '%', (p) => p.cpu * 100, (p) => percent(p.cpu)),
    ...(withoutGpu ? [] : [measure('gpu', 'GPU', '%', (p) => p.gpu * 100, (p) => percent(p.gpu))]),
    measure('memory', 'Memory', 'MB', (p) => Math.round(p.memory / 1_048_576), (p) => memory(p.memory)),
    measure('network', 'Network', 'KB/s', (p) => total(p.net) / 1000, (p) => speed(total(p.net))),
  ]
}

// ── What is inside an app ───────────────────────────────────────────────────

const used = (load: { cpu: number; gpu: number; memory: number }): string =>
  [...(load.gpu >= 0.005 ? [`GPU ${percent(load.gpu)}`] : []), `CPU ${percent(load.cpu)}`, memory(load.memory)].join(', ')

/** The reader counts time from the start of 2001, as macOS does. */
const SINCE_2001 = 978_307_200

function member(each: Member): Item {
  const opened = each.started === undefined ? null : new Date((each.started + SINCE_2001) * 1000)
  const today = opened?.toDateString() === new Date().toDateString()
  const time = opened?.toLocaleString('en-GB', { ...(today ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit' })
  const doing = each.work.map((work) => `${work.name} ${percent(work.cpu)}`).join(', ')
  return {
    key: `process ${each.pid}`,
    label: time ? `Opened ${time}, process ${each.pid}` : `Process ${each.pid}`,
    description: doing ? `${used(each.load)}: ${doing}` : used(each.load),
  }
}

/** For a browser-style app, the processes in a group are often its windows and tabs. */
function processes(groups: readonly ProcessGroup[], most: number): Item[] {
  return [...groups]
    .sort((a, b) => b.load.memory - a.load.memory || a.name.localeCompare(b.name))
    .slice(0, most)
    .map((group) => ({
      key: group.name,
      label: group.count > 1 ? `${group.name} (${group.count})` : group.name,
      description: used(group.load),
      ...(group.members.length > 0
        ? { children: [...group.members].sort((a, b) => b.load.cpu - a.load.cpu || b.load.memory - a.load.memory).slice(0, most).map(member) }
        : {}),
    }))
}

/** What a connection is for, by the number that the reader gives it. */
const KINDS = ['Web', 'Live web connections', 'SSH', 'Mail and push', 'Databases', 'Screen sharing', 'Lookups', 'VPN tunnel', 'Other']

function connection(row: Connection, whole: boolean): Item {
  const parts = [whole && row.app !== row.process ? `${row.process} in ${row.app}` : row.process]
  if (row.port > 0) parts.push(`port ${row.port}`)
  if (row.viaVPN) parts.push('through your VPN')
  if (row.open > 1) parts.push(`${row.open} connections`)
  if (row.open === 0) parts.push('closed')
  return {
    key: [row.app, row.process, row.kind, row.remote, row.port, row.viaVPN].join('|'),
    label: row.remote,
    description: `${downAndUp(row.bytes, size)}, ${parts.join(', ')}`,
  }
}

function connections(traffic: AppTraffic | undefined, whole: boolean, most: number): Item[] {
  const kinds = new Map<number, Connection[]>()
  for (const row of traffic?.rows ?? []) kinds.set(row.kind, [...(kinds.get(row.kind) ?? []), row])
  return [...kinds]
    .map(([kind, list]) => ({ kind, list, bytes: list.reduce((sum, row) => ({ down: sum.down + row.bytes.down, up: sum.up + row.bytes.up }), NOTHING) }))
    .sort((a, b) => total(b.bytes) - total(a.bytes) || a.kind - b.kind)
    .map(({ kind, list, bytes }) => ({
      key: `kind ${kind}`,
      label: KINDS[kind] ?? 'Other',
      description: downAndUp(bytes, size),
      children: [...list].sort((a, b) => total(b.bytes) - total(a.bytes)).slice(0, most).map((row) => connection(row, whole)),
    }))
}

/** An app's processes and its traffic, or the whole machine's traffic. At most `most` of each are listed. */
export function detail(id: string, name: string, usage: Usage, traffic: Traffic | undefined, most: number): Item {
  const whole = id === WHOLE
  const groups = usage.apps.find((app) => app.id === id)?.processes ?? []
  return {
    id: whole ? 'whole' : `app ${id}`,
    title: whole ? name : id,
    processes: processes(groups, most),
    traffic: connections(whole ? traffic?.everything : traffic?.apps.find((app) => app.id === id), whole, most),
  }
}
