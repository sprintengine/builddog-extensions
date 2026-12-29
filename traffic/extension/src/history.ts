// The last five minutes of each app. A reading comes every two seconds, and
// three of them make one point, so that a chart is small enough to send often.

import type { Bytes, Load } from './reader'

export type Point = Load & { net: Bytes }
const EMPTY: Point = { cpu: 0, gpu: 0, memory: 0, net: { down: 0, up: 0 } }

const READINGS = 3
const POINTS = 50

/** The id of the whole machine, which the reader gives an empty name. */
export const WHOLE = ''

export class History {
  private readings = 0
  private times: string[] = []
  private kept = new Map<string, Point[]>()

  /** Adds one reading of the whole machine and of every app that runs. */
  add(now: Map<string, Point>, at: Date): void {
    const seen = this.readings % READINGS
    this.readings += 1
    if (seen === 0) this.times = [...this.times, at.toLocaleTimeString('en-GB')].slice(-POINTS)
    for (const id of this.kept.keys()) if (!now.has(id)) this.kept.delete(id)
    for (const [id, point] of now) {
      // An app that has just started used nothing before now.
      let points = this.kept.get(id) ?? Array.from({ length: this.times.length - (seen === 0 ? 1 : 0) }, () => EMPTY)
      if (seen === 0) points = [...points, point].slice(-POINTS)
      else points = [...points.slice(0, -1), mean(points.at(-1) ?? EMPTY, point, seen)]
      this.kept.set(id, points)
    }
  }

  of(id: string): Array<{ at: string; point: Point }> {
    const points = this.kept.get(id)
    return this.times.map((at, i) => ({ at, point: points?.[i] ?? EMPTY }))
  }
}

/** The mean of `count` readings, whose mean is `before`, and one more. */
function mean(before: Point, next: Point, count: number): Point {
  const mix = (a: number, b: number): number => (a * count + b) / (count + 1)
  return {
    cpu: mix(before.cpu, next.cpu),
    gpu: mix(before.gpu, next.gpu),
    memory: mix(before.memory, next.memory),
    net: { down: mix(before.net.down, next.net.down), up: mix(before.net.up, next.net.up) },
  }
}
