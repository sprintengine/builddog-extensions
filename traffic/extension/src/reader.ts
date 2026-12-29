// The program that measures this Mac (bin/traffic-log), and what it sends:
// one line of JSON every two seconds for the apps, and one for the network.

import { execFile, spawn } from 'node:child_process'
import { hostname } from 'node:os'
import { createInterface } from 'node:readline'

export type Bytes = { down: number; up: number }
export type Load = { cpu: number; gpu: number; memory: number }
export type Member = { pid: number; started?: number; load: Load; work: Array<{ name: string; cpu: number }> }
export type ProcessGroup = { name: string; count: number; load: Load; members: Member[] }
export type App = { id: string; load: Load; processes: ProcessGroup[] }
export type Disk = { name: string; free: number; total: number }
export type Usage = {
  totalMemory: number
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

/** Measures this machine with `program`, and starts it again if it ends by itself. */
export function readThisMachine(program: string): Read {
  return (onNews) => {
    if (process.platform !== 'darwin' || process.arch !== 'arm64') {
      onNews({ problem: 'Traffic can only read Macs with Apple silicon for now.' })
      return () => {}
    }
    let stopped = false
    let stopOne = (): void => {}
    let retry: NodeJS.Timeout | undefined
    const start = (): void => {
      // It runs for as long as its input is open, so it ends when this worker does.
      const child = spawn(program, ['--stream'], { stdio: ['pipe', 'pipe', 'ignore'] })
      stopOne = () => {
        child.stdin.destroy()
        child.kill()
      }
      let ended = false
      const again = (): void => {
        if (stopped || ended) return
        ended = true
        onNews({ problem: 'The part of Traffic that measures this Mac stopped. It will start again in a few seconds.' })
        retry = setTimeout(start, RETRY_MS)
      }
      child.on('error', again)
      child.on('exit', again)
      child.stdin.on('error', () => {})
      createInterface({ input: child.stdout }).on('line', (line) => {
        if (stopped) return
        try {
          onNews(JSON.parse(line) as News)
        } catch {
          // The last line of a program that was stopped can be cut short.
        }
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
