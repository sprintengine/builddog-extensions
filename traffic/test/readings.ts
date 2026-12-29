// Readings as the reader sends them, for a made-up Mac.

import type { App, Connection, Traffic, Usage } from '../extension/src/reader'

const GB = 1_073_741_824

export const app = (id: string, cpu: number, memory: number, more: Partial<App> = {}): App => {
  const load = { cpu, gpu: 0, memory }
  return { id, load, processes: [{ name: id, count: 1, load, members: [] }], ...more }
}

export const usage = (apps: App[], cpu = 0.2): Usage => ({
  totalMemory: 16 * GB,
  health: { system: 'macOS 26.2', uptime: 7200, disks: [{ name: 'Disk', free: 5e9, total: 100e9 }], lowOnMemory: false, hot: false },
  everything: { id: '', load: { cpu, gpu: 0.1, memory: 8 * GB }, processes: [] },
  apps,
})

export const row = (more: Partial<Connection> = {}): Connection => ({
  app: 'Browser', process: 'Browser Helper', kind: 0, remote: 'example.com', port: 0, viaVPN: false, open: 1, bytes: { down: 2000, up: 500 }, ...more,
})

export const traffic = (rows: Connection[]): Traffic => {
  const of = (id: string, list: Connection[]) => ({ id, bytes: { down: 0, up: 0 }, rate: { down: 3000, up: 1000 }, rows: list })
  return { everything: of('', rows), apps: [...new Set(rows.map((each) => each.app))].map((id) => of(id, rows.filter((each) => each.app === id))) }
}
