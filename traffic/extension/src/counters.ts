// Makes sense of the raw counters that the Linux and Windows readers send.
//
// This does what Engine, UsageEngine and CounterReader do in the Traffic Mac
// app, for the parts that this door shows. Traffic that never leaves the
// machine is left out.

import { reverse } from 'node:dns/promises'

import type { App, AppTraffic, Bytes, Connection, Load, Member, News, ProcessGroup, Usage } from './reader'

type Proc = { pid: number; app: string; label: string; seconds: number; memory: number; started: number; gpu?: number; args?: string[] }
type Socket = { pid: number; proto: string; local: string; lport: number; remote: string; rport: number; down: number; up: number }
export type Line = {
  cores: number
  memoryTotal: number
  memoryUsed: number
  cpu: number
  /** Left out by the Linux reader, which can't tell. */
  gpu?: number
  net: [number, number]
  health: NonNullable<Usage['health']>
  names: { [pid: string]: [string, string] }
  totals: { [pid: string]: [number, number] }
  sockets: Socket[]
  listening: { [port: string]: number }
  procs: Proc[]
}

/** Seconds between two lines. */
const INTERVAL = 2
/** How many lines a rate is averaged over. */
const RATE = 3
/** The Mac's reader counts time from the start of 2001, so this does too. */
const SINCE_2001 = 978_307_200

const add = (a: Bytes, b: Bytes): Bytes => ({ down: a.down + b.down, up: a.up + b.up })
const total = (b: Bytes): number => b.down + b.up
const NOTHING: Bytes = { down: 0, up: 0 }
/** What was added since `old`. A counter that went backwards belongs to something new. */
const since = (now: Bytes, old: Bytes | undefined): Bytes =>
  !old || now.down < old.down || now.up < old.up ? now : { down: now.down - old.down, up: now.up - old.up }
const rate = (recent: readonly Bytes[]): Bytes => {
  const sum = recent.reduce(add, NOTHING)
  const seconds = Math.max(1, recent.length) * INTERVAL
  return { down: Math.trunc(sum.down / seconds), up: Math.trunc(sum.up / seconds) }
}

// ── What a connection is for ────────────────────────────────────────────────

const WEB = 0
const LIVE = 1
const OTHER = 8
const PORTS: ReadonlyArray<[kind: number, ports: readonly number[]]> = [
  [WEB, [80, 443, 8080, 8443]],
  [2, [22]],
  [3, [25, 110, 143, 465, 587, 993, 995, 5222, 5223, 5228]],
  [4, [1433, 3306, 5432, 6379, 9200, 27017]],
  [5, [3283, 3389, 5900, 5901, 5902]],
  [6, [53, 67, 68, 123, 137, 138, 546, 547, 853, 1900, 3702, 5353, 5355]],
  [7, [500, 1194, 4500, 41641, 51820]],
]

export function kindOf(port: number, process: string): number {
  if (/^(ssh$|sshd|mosh)/i.test(process)) return 2
  return PORTS.find(([, ports]) => ports.includes(port))?.[0] ?? OTHER
}

/** Tailscale gives out addresses from 100.64.0.0 to 100.127.255.255. */
function onTailnet(address: string): boolean {
  const [a, b = 0] = address.split('.').map(Number)
  return address.startsWith('fd7a:115c:a1e0:') || (a === 100 && b >= 64 && b <= 127)
}

/** Browser-style apps give each process a job, and name it in the process's arguments. */
export function roleOf(args: readonly string[]): string | undefined {
  const value = (option: string): string | undefined => args.find((arg) => arg.startsWith(`${option}=`))?.slice(option.length + 1)
  const type = value('--type')
  if (type === 'renderer') return args.includes('--extension-process') ? 'Extensions' : 'Windows and tabs'
  if (type === 'gpu-process') return 'Drawing'
  if (type !== 'utility') return undefined
  const job = value('--utility-sub-type') ?? ''
  if (job.startsWith('network.')) return 'Network'
  if (job.startsWith('audio.') || job.startsWith('video_capture.')) return 'Sound and video'
  if (job.startsWith('storage.')) return 'Storage'
  if (job.startsWith('node.')) return 'Background code'
  return 'Helpers'
}

// ── Whose address it is ─────────────────────────────────────────────────────

const COMPANIES: ReadonlyArray<[domain: string, name: string]> = [
  ['1e100.net', 'Google'], ['googleusercontent.com', 'Google Cloud'], ['google.com', 'Google'], ['dns.google', 'Google'],
  ['amazonaws.com', 'Amazon Web Services'], ['cloudfront.net', 'Amazon CloudFront'], ['github.com', 'GitHub'], ['apple.com', 'Apple'],
  ['aaplimg.com', 'Apple'], ['akamaitechnologies.com', 'Akamai'], ['fbcdn.net', 'Meta'], ['facebook.com', 'Meta'],
  ['cloudflare.com', 'Cloudflare'], ['one.one', 'Cloudflare'],
]
const LOOKUPS_AT_ONCE = 4

/** Asks the machine's DNS server which name belongs to an address, once for each address and a few at a time. */
export function lookUp(ask: (address: string) => Promise<string[]> = reverse): (address: string) => string {
  const names = new Map<string, string>()
  const waiting: string[] = []
  let asking = 0
  const next = (): void => {
    while (asking < LOOKUPS_AT_ONCE) {
      const address = waiting.pop()
      if (address === undefined) return
      asking += 1
      ask(address)
        .then(
          ([host]) => {
            if (host) names.set(address, COMPANIES.find(([domain]) => host === domain || host.endsWith(`.${domain}`))?.[1] ?? host)
          },
          () => {},
        )
        .finally(() => {
          asking -= 1
          next()
        })
    }
  }
  return (address) => {
    if (/^(224\.|239\.|ff)|\.255$/i.test(address)) return 'Devices on your network'
    if (!names.has(address)) {
      names.set(address, address)
      waiting.push(address)
      next()
    }
    return names.get(address) ?? address
  }
}

// ── The readings ────────────────────────────────────────────────────────────

type Bucket = { app: string; process: string; kind: number; address: string; port: number; viaVPN: boolean }
type Live = { bucket: Bucket; counter: Bytes; total: Bytes; recent: Bytes[]; first: number; spells: number; lastSpell: number }
type Sender = { app: string; label: string; counter: Bytes; live: Map<string, Live> }
const BRIEF = 'Brief connections'

export class Counters {
  private turn = 0
  private last = new Map<number, Proc>()
  private lastAt = 0
  private network: Bytes | undefined
  private recent: Bytes[] = []
  private senders = new Map<number, Sender>()
  private ended = new Map<string, { bucket: Bucket; bytes: Bytes }>()
  private rates = new Map<string, Bytes[]>()

  private readonly nameOf: (address: string) => string

  constructor(nameOf: (address: string) => string = lookUp()) {
    this.nameOf = nameOf
  }

  /** `at` is in seconds. */
  read(line: Line, at: number): News {
    const usage = this.usage(line, at)
    const traffic = this.traffic(line)
    this.turn += 1
    return { usage, traffic }
  }

  private usage(line: Line, at: number): Usage {
    const elapsed = this.last.size > 0 ? at - this.lastAt : 0
    const apps = new Map<string, Map<string, ProcessGroup>>()
    for (const proc of line.procs) {
      if (!proc.app) continue
      const old = this.last.get(proc.pid)
      // Processor time that went backwards means that the process id was used again.
      const before = old && old.seconds <= proc.seconds ? old : proc
      const load: Load = {
        cpu: elapsed > 0 ? (proc.seconds - before.seconds) / elapsed / line.cores : 0,
        // This counter drops when a process closes a window, so a drop counts as nothing.
        gpu: elapsed > 0 ? Math.min(1, Math.max(0, (proc.gpu ?? 0) - (before.gpu ?? 0)) / elapsed) : 0,
        memory: proc.memory,
      }
      const groups = apps.get(proc.app) ?? new Map<string, ProcessGroup>()
      apps.set(proc.app, groups)
      const name = roleOf(proc.args ?? []) ?? proc.label
      const group = groups.get(name) ?? { name, count: 0, load: { cpu: 0, gpu: 0, memory: 0 }, members: [] }
      groups.set(name, group)
      group.count += 1
      group.load = sum(group.load, load)
      group.members.push({ pid: proc.pid, started: proc.started - SINCE_2001, load, work: [] })
    }
    this.last = new Map(line.procs.map((proc) => [proc.pid, proc]))
    this.lastAt = at
    const list: App[] = [...apps].map(([id, groups]) => {
      const processes = [...groups.values()].map((group) => ({ ...group, members: group.count > 1 ? group.members.sort(byAge) : [] }))
      return { id, load: processes.reduce((all, group) => sum(all, group.load), { cpu: 0, gpu: 0, memory: 0 }), processes }
    })
    return {
      totalMemory: line.memoryTotal,
      health: line.health,
      ...(line.gpu === undefined ? { withoutGpu: true } : {}),
      // The first line has nothing to compare with, so it has no processor use.
      everything: { id: '', load: { cpu: line.cpu, gpu: line.gpu ?? 0, memory: line.memoryUsed }, processes: [], history: elapsed > 0 ? [0] : [] },
      apps: list,
    }
  }

  private traffic(line: Line): News['traffic'] {
    const first = this.turn === 0
    const moved = new Map<string, Bytes>()
    const count = (app: string, bytes: Bytes): void => void moved.set(app, add(moved.get(app) ?? NOTHING, bytes))
    const owners = new Map<number, [app: string, label: string]>(line.procs.map((proc) => [proc.pid, [proc.app, proc.label]]))
    for (const [pid, names] of Object.entries(line.names)) if (!owners.has(Number(pid))) owners.set(Number(pid), names)
    const sockets = new Map<number, Socket[]>()
    for (const socket of line.sockets) sockets.set(socket.pid, [...(sockets.get(socket.pid) ?? []), socket])

    for (const [key, [down, up]] of Object.entries(line.totals)) {
      const pid = Number(key)
      const [app, label] = owners.get(pid) ?? ['Other', 'Other']
      let sender = this.senders.get(pid)
      if (sender && sender.label !== label) {
        this.retireAll(sender)
        sender = undefined
      }
      sender ??= { app, label, counter: NOTHING, live: new Map() }
      this.senders.set(pid, sender)
      const all = first ? NOTHING : since({ down, up }, sender.counter)
      sender.counter = { down, up }

      let explained = NOTHING
      let staysInside = false
      const seen = new Set<string>()
      for (const socket of sockets.get(pid) ?? []) {
        const id = [socket.proto, socket.local, socket.lport, socket.remote, socket.rport].join(' ')
        const inside = socket.remote.startsWith('127.') || socket.remote === '::1' || socket.remote === socket.local
        const inbound = line.listening[socket.lport] !== undefined
        const port = inbound || socket.rport === 0 ? socket.lport : socket.rport
        const counter = { down: socket.down, up: socket.up }
        const live: Live = sender.live.get(id) ?? {
          bucket: { app, process: label, kind: kindOf(port, label), address: inside ? '' : socket.remote, port, viaVPN: !inside && onTailnet(socket.local) },
          counter: NOTHING, total: NOTHING, recent: [], first: this.turn, spells: 0, lastSpell: -1,
        }
        const delta = first ? NOTHING : since(counter, live.counter)
        live.counter = counter
        live.total = add(live.total, delta)
        live.recent = [...live.recent, delta].slice(-RATE)
        if (total(delta) > 0) {
          const spell = Math.floor((this.turn * INTERVAL + INTERVAL) / 10)
          if (spell !== live.lastSpell) live.spells += 1
          live.lastSpell = spell
        }
        // Open for over a minute, with data in at least four separate spells of ten seconds.
        if (live.bucket.kind === WEB && (this.turn - live.first) * INTERVAL >= 60 && live.spells >= 4) live.bucket = { ...live.bucket, kind: LIVE }
        sender.live.set(id, live)
        seen.add(id)
        explained = add(explained, delta)
        if (inside) staysInside = true
        else count(app, delta)
      }

      let closed: Live | undefined
      for (const [id, live] of sender.live) {
        if (seen.has(id)) continue
        if (!closed || total(live.total) > total(closed.total)) closed = live
        this.retire(live)
        sender.live.delete(id)
      }
      // The process's own total also covers connections that opened and closed between two lines.
      const rest = { down: Math.max(0, all.down - explained.down), up: Math.max(0, all.up - explained.up) }
      if (total(rest) > 0) {
        const onlyInside = staysInside && [...sender.live.values()].every((live) => live.bucket.address === '')
        const bucket = closed?.bucket ?? { app, process: label, kind: kindOf(0, label), address: onlyInside ? '' : BRIEF, port: 0, viaVPN: false }
        this.end(bucket, rest)
        if (bucket.address !== '') count(app, rest)
      }
    }
    for (const [pid, sender] of this.senders) {
      if (line.totals[pid]) continue
      this.retireAll(sender)
      this.senders.delete(pid)
    }
    // An app that has just started sent nothing in the lines before. The first line has no rate.
    const before = Array<Bytes>(Math.min(RATE, Math.max(0, this.turn - 1))).fill(NOTHING)
    if (!first)
      for (const app of new Set([...this.rates.keys(), ...moved.keys()]))
        this.rates.set(app, [...(this.rates.get(app) ?? before), moved.get(app) ?? NOTHING].slice(-RATE))

    // Without admin rights the apps don't add up to everything, so the machine's own counters give its rate.
    const now = { down: line.net[0], up: line.net[1] }
    if (this.network) this.recent = [...this.recent, since(now, this.network)].slice(-RATE)
    this.network = now

    const rows = this.rows()
    const apps = new Map<string, Connection[]>()
    for (const row of rows) {
      const list = apps.get(row.app)
      if (list) list.push(row)
      else apps.set(row.app, [row])
    }
    const outside = rows.filter((row) => !row.viaVPN)
    return {
      everything: entry('', outside, this.recent),
      apps: [...apps].map(([id, list]) => entry(id, list, this.rates.get(id) ?? [])),
    }
  }

  private rows(): Connection[] {
    const rows = new Map<string, Connection>()
    const put = (bucket: Bucket, bytes: Bytes, open: number): void => {
      if (bucket.address === '' || total(bytes) === 0) return
      const remote = bucket.address === BRIEF ? BRIEF : this.nameOf(bucket.address)
      const { app, process, kind, viaVPN } = bucket
      const port = kind === OTHER ? bucket.port : 0
      const key = JSON.stringify([app, process, kind, remote, port, viaVPN])
      const row = rows.get(key) ?? { app, process, kind, remote, port, viaVPN, open: 0, bytes: NOTHING }
      rows.set(key, { ...row, open: row.open + open, bytes: add(row.bytes, bytes) })
    }
    for (const { bucket, bytes } of this.ended.values()) put(bucket, bytes, 0)
    for (const sender of this.senders.values()) for (const live of sender.live.values()) put(live.bucket, live.total, 1)
    return [...rows.values()].sort((a, b) => total(b.bytes) - total(a.bytes))
  }

  private retireAll(sender: Sender): void {
    for (const live of sender.live.values()) this.retire(live)
  }

  private retire(live: Live): void {
    if (total(live.total) > 0) this.end(live.bucket, live.total)
  }

  private end(bucket: Bucket, bytes: Bytes): void {
    const key = JSON.stringify(bucket)
    this.ended.set(key, { bucket, bytes: add(this.ended.get(key)?.bytes ?? NOTHING, bytes) })
  }
}

const sum = (a: Load, b: Load): Load => ({ cpu: a.cpu + b.cpu, gpu: a.gpu + b.gpu, memory: a.memory + b.memory })
const byAge = (a: Member, b: Member): number => (a.started ?? 0) - (b.started ?? 0) || a.pid - b.pid
const entry = (id: string, rows: Connection[], recent: readonly Bytes[]): AppTraffic => ({
  id,
  bytes: rows.reduce((all, row) => add(all, row.bytes), NOTHING),
  rate: rate(recent),
  rows,
})
