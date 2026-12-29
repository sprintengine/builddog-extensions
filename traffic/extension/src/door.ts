// The door: who looks at which page, and what each of them is sent.
//
// Measuring costs something, so it runs only while somebody has the door open.
// Each viewer is sent only the page that it shows.

import { AsyncResource } from 'node:async_hooks'

import { definePanel } from '@builddog/extension-sdk/surfaces'

import { memory, percent } from './format'
import { History, type Point, WHOLE } from './history'
import { ALL, APPS, layout } from './layout'
import type { News, Read, Traffic, Usage } from './reader'
import { card, charts, columns, detail, gone, type Item, rows, type Sort, SORTS } from './view'

/** How many apps can be compared on one machine. */
const MOST_PICKED = 3
/** How long to go on measuring once nobody looks, so that closing the door for a moment loses nothing. */
const LINGER_MS = 30_000
/** A viewer's data may take 32 KiB. This leaves room for what the viewer adds itself. */
const VIEW_BYTES = 28_000
const BUSY_MS = 60_000

type Model = { nav: { items: Item[] }; machines: Item[] }
const EMPTY = { compared: [], charts: [], columns: [], rows: [], details: [] }
type Looking = { page: string; picked: string[]; sort: Sort }

export type DoorOptions = { read: Read; name: Promise<string>; linger?: number; now?: () => Date }

export function createDoor({ read, name: named, linger = LINGER_MS, now = () => new Date() }: DoorOptions) {
  // Measuring outlives the press or the opening that set it going, so it runs as the worker's own work.
  const own = new AsyncResource('traffic')
  const looking = new Map<string, Looking>()
  let name = 'This computer'
  let usage: Usage | undefined
  let traffic: Traffic | undefined
  let problem: string | undefined
  let history = new History()
  let busySince: number | null = null
  let stop: (() => void) | null = null
  /** Since when nobody has looked. */
  let aloneSince: number | null = null

  const shared = (): Model => ({
    nav: {
      items: [
        { id: ALL, label: 'All machines' },
        {
          id: APPS,
          label: 'Apps',
          ...(usage ? { detail: `CPU ${percent(usage.everything.load.cpu)}, memory ${memory(usage.everything.load.memory)}` } : {}),
        },
      ],
    },
    machines: [card(name, usage, traffic, problem, busySince !== null && now().getTime() - busySince >= BUSY_MS)],
  })

  /** The part of a viewer's data that this page needs. The other page's part is empty. */
  function page(look: Looking): { [key: string]: Item[] } {
    if (!usage) return EMPTY
    const reading = usage
    if (look.page !== APPS)
      return { ...EMPTY, compared: look.picked.map((app) => ({ id: app, app, machine: name, remove: `Remove ${app} on ${name}`, charts: charts([app], history, reading.withoutGpu) })) }
    const apps = look.picked.length > 0 ? look.picked : [WHOLE]
    const drawn = { ...EMPTY, charts: charts(apps, history, reading.withoutGpu), columns: columns(reading) }
    const running = new Set(reading.apps.map((app) => app.id))
    const all = [...look.picked.filter((app) => !running.has(app)).map(gone), ...rows(reading, traffic, look.sort)]
    // What does not fit is left out from the end: the smallest processes and connections first, then the last apps.
    for (const [list, most] of [[200, 12], [100, 8], [60, 5], [40, 3], [20, 1]] as const) {
      const whole = {
        ...drawn,
        // A picked app stays listed, so that it can be cleared.
        rows: all.filter((each, i) => i < list || look.picked.includes(String(each.key))),
        details: apps.map((id) => detail(id, name, reading, traffic, most)),
      }
      if (Buffer.byteLength(JSON.stringify(whole)) <= VIEW_BYTES) return whole
    }
    return drawn
  }

  function send(viewerId: string): void {
    const look = looking.get(viewerId)
    if (!look) return
    // In one write, so that the page before and this one never have to fit together.
    door.view(viewerId).write('/view/page', { ...page(look), ...(problem ? { note: problem } : {}) })
  }

  function sendAll(): void {
    door.model(null).replace(shared())
    for (const { id } of door.viewers(null)) send(id)
  }

  /** Stops measuring once nobody has looked for a while. Answers whether it stopped. */
  function haltIfAlone(): boolean {
    const viewers = door.viewers(null)
    for (const id of looking.keys()) if (!viewers.some((viewer) => viewer.id === id)) looking.delete(id)
    if (viewers.length > 0) {
      aloneSince = null
      return false
    }
    aloneSince ??= now().getTime()
    if (now().getTime() - aloneSince < linger) return false
    halt()
    // The next viewer is told that a reading is on its way, and not what was true when this stopped.
    door.model(null).replace(shared())
    return true
  }

  function hear(news: News): void {
    if (haltIfAlone()) return
    if (news.traffic) traffic = news.traffic
    if (news.problem) {
      problem = news.problem
      usage = undefined
      traffic = undefined
      history = new History()
      busySince = null
      sendAll()
    }
    // The network's news waits for the next reading of the apps, so that a viewer is sent one change and not two.
    if (!news.usage || news.usage.everything.history?.length === 0) return
    usage = news.usage
    problem = undefined
    const rates = new Map((traffic?.apps ?? []).map((app) => [app.id, app.rate]))
    const points = new Map<string, Point>(usage.apps.map((app) => [app.id, { ...app.load, net: rates.get(app.id) ?? { down: 0, up: 0 } }]))
    points.set(WHOLE, { ...usage.everything.load, net: traffic?.everything.rate ?? { down: 0, up: 0 } })
    history.add(points, now())
    if (usage.everything.load.cpu <= 0.9) busySince = null
    else busySince ??= now().getTime()
    sendAll()
  }

  function start(): void {
    aloneSince = null
    if (stop) return
    problem = undefined
    // The first news waits until the viewer that set this off has its page.
    own.runInAsyncScope(() => {
      let ended = false
      const first = setImmediate(() => {
        if (!ended) end = read(hear)
      })
      let end = (): void => clearImmediate(first)
      stop = () => {
        ended = true
        end()
      }
    })
  }

  function halt(): void {
    stop?.()
    stop = null
    usage = undefined
    traffic = undefined
    history = new History()
    busySince = null
  }

  const look = (viewerId: string): Looking => {
    let held = looking.get(viewerId)
    if (!held) {
      held = { page: ALL, picked: [], sort: { column: 'cpu', direction: 'desc' } }
      looking.set(viewerId, held)
    }
    return held
  }

  const door = definePanel<Model>({
    id: 'traffic',
    layout,
    load: async () => {
      name = await named
      return shared()
    },
    view: () => {
      start()
      return { nav: { selected: ALL }, picked: [], sort: { column: 'cpu', direction: 'desc' }, page: EMPTY }
    },
    // Nothing here changes what another viewer sees, so a person who may only look can use all of it.
    viewActions: {
      'nav.select': ({ context, viewer }) => {
        look(viewer.id).page = context.id === APPS ? APPS : ALL
        send(viewer.id)
      },
      'machine.open': ({ viewer, view }) => {
        view.write('/view/nav/selected', APPS)
        look(viewer.id).page = APPS
        send(viewer.id)
      },
      'apps.sort': ({ context, viewer, view }) => {
        const asked = context.$event as Partial<Sort> | undefined
        const column = SORTS.find((each) => each === asked?.column)
        if (!column) return
        const sort: Sort = { column, direction: asked?.direction === 'asc' ? 'asc' : 'desc' }
        look(viewer.id).sort = sort
        view.write('/view/sort', sort)
        send(viewer.id)
      },
      'apps.pick': ({ context, viewer, view, edit }) => {
        const keys = (context.$event as { keys?: unknown } | undefined)?.keys
        const known = new Set([...(usage?.apps ?? []).map((app) => app.id), ...look(viewer.id).picked])
        const asked = Array.isArray(keys) ? keys.filter((key): key is string => typeof key === 'string' && known.has(key)) : []
        const held = look(viewer.id)
        // The apps that were picked already keep their place, and so their colour.
        const kept = held.picked.filter((app) => asked.includes(app))
        const next = [...kept, ...asked.filter((app) => !kept.includes(app))]
        held.picked = next.slice(0, MOST_PICKED)
        view.write('/view/picked', held.picked)
        send(viewer.id)
        if (next.length > MOST_PICKED) edit.refuse(`You can compare ${MOST_PICKED} apps at a time. Clear one first.`)
      },
      'app.drop': ({ context, viewer, view }) => {
        const held = look(viewer.id)
        held.picked = held.picked.filter((app) => app !== context.id)
        view.write('/view/picked', held.picked)
        send(viewer.id)
      },
    },
  })

  return { door, halt }
}
