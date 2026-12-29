// The program that measures this machine, and what it sends: a line of JSON
// every two seconds. A Mac's has the finished readings, with a line for the
// apps and one for the network. The others have raw counters (see counters.ts).

import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { createInterface } from 'node:readline'

import { Counters, type Line } from './counters'

export type Bytes = { down: number; up: number }
export type Load = { cpu: number; gpu: number; memory: number }
export type Member = { pid: number; started?: number; load: Load; work: Array<{ name: string; cpu: number }> }
export type ProcessGroup = { name: string; count: number; load: Load; members: Member[] }
export type App = { id: string; load: Load; processes: ProcessGroup[] }
export type Disk = { name: string; free: number; total: number }
export type Usage = {
  totalMemory: number
  /** Set when the reader can't tell how busy the graphics chip is. */
  withoutGpu?: boolean
  health?: { system: string; uptime: number; disks: Disk[]; lowOnMemory: boolean; hot: boolean }
  /** `history` is empty in the first reading, which has nothing to compare with and so no processor use. */
  everything: App & { history?: unknown[] }
  apps: App[]
}
export type Connection = {
  app: string
  process: string
  kind: number
  remote: string
  port: number
  viaVPN: boolean
  open: number
  bytes: Bytes
}
export type AppTraffic = { id: string; bytes: Bytes; rate: Bytes; rows: Connection[] }
export type Traffic = { everything: AppTraffic; apps: AppTraffic[] }

export type News = { usage?: Usage; traffic?: Traffic; problem?: string }
/** Starts measuring, and answers what stops it. */
export type Read = (onNews: (news: News) => void) => () => void

const RETRY_MS = 5_000
/** The Windows reader stops after 30 seconds without a line, because Windows doesn't always say that a program has gone. */
const BEAT_MS = 10_000

/** A program that measures this machine, and how to read what it prints. */
type Program = {
  command: string
  args: readonly string[]
  /** The lines that it is sent first. It is then sent an empty line now and again. */
  script?: string
  /** What to say when the command isn't on this machine. */
  missing?: string
  parse: () => (line: string) => News
}

/** Takes a script from its input, up to a line that says #END, and runs it. */
const POWERSHELL =
  "$s=@(); while(($l=[Console]::In.ReadLine()) -ne '#END'){$s+=$l}; & ([scriptblock]::Create($s -join [char]10))"

/** The Linux and Windows readers send raw counters, which are worked out here. */
const fromCounters = () => {
  const counters = new Counters()
  return (line: string): News => counters.read(JSON.parse(line) as Line, performance.now() / 1000)
}

/** The program for this machine, or why there is none. `file` finds a file of this extension. */
export function programFor(platform: string, arch: string, file: (path: string) => string): Program | string {
  if (platform === 'darwin' && arch === 'arm64')
    return { command: file('bin/traffic-log'), args: ['--stream'], parse: () => (line) => JSON.parse(line) as News }
  if (platform === 'linux')
    return {
      command: 'python3',
      args: [file('bin/linux.py')],
      missing: 'Traffic needs Python 3 to measure this computer. Install python3, and this card fills in by itself.',
      parse: fromCounters,
    }
  if (platform === 'win32')
    return {
      command: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL],
      script: `${readFileSync(file('bin/windows.ps1'), 'utf8')}\n#END\n`,
      parse: fromCounters,
    }
  return platform === 'darwin' ? 'Traffic can only read Macs that have Apple silicon.' : 'Traffic can read Macs, Linux and Windows, but not this computer.'
}

/** Measures this machine, and starts the program again if it ends by itself. */
export function readThisMachine(program: Program | string): Read {
  return (onNews) => {
    if (typeof program === 'string') {
      onNews({ problem: program })
      return () => {}
    }
    let stopped = false
    let stopOne = (): void => {}
    let retry: NodeJS.Timeout | undefined
    const start = (): void => {
      // It runs for as long as its input is open, so it ends when this worker does.
      const child = spawn(program.command, program.args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true })
      const parse = program.parse()
      let beat: NodeJS.Timeout | undefined
      stopOne = () => {
        clearInterval(beat)
        child.stdin.destroy()
        child.kill()
      }
      let ended = false
      const again = (error?: NodeJS.ErrnoException): void => {
        clearInterval(beat)
        if (stopped || ended) return
        ended = true
        const missing = error?.code === 'ENOENT' ? program.missing : undefined
        onNews({ problem: missing ?? 'The part of Traffic that measures this computer stopped. It will start again in a few seconds.' })
        retry = setTimeout(start, RETRY_MS)
      }
      child.on('error', again)
      child.on('exit', () => again())
      child.stdin.on('error', () => {})
      if (program.script !== undefined) {
        child.stdin.write(program.script)
        beat = setInterval(() => child.stdin.write('\n'), BEAT_MS)
      }
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (stopped) return
        let news: News
        try {
          news = parse(line)
        } catch {
          // The last line of a program that was stopped can be cut short.
          return
        }
        onNews(news)
      })
    }
    start()
    return () => {
      stopped = true
      clearTimeout(retry)
      stopOne()
    }
  }
}

/** The name that the person gave this machine. */
export function machineName(): Promise<string> {
  const plain = hostname().replace(/\.local$/, '')
  if (process.platform !== 'darwin') return Promise.resolve(plain)
  return new Promise((resolve) => {
    execFile('/usr/sbin/scutil', ['--get', 'ComputerName'], { timeout: 3000 }, (error, out) => resolve(error ? plain : out.trim() || plain))
  })
}
