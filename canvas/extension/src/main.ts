// The Canvas worker: it keeps the machine's boards, serves the door's methods
// and the canvas_* tools, sets the door's list in the sidebar, and asks the
// hidden page for everything that needs a document.

import type { MainHost, ModuleMethodRegistrations } from '@builddog/extension-sdk'

import type { CanvasMethods, CanvasSignals } from './shared/contract'
import { createGeometryClient, type GeometryClient } from './worker/geometry'
import { createDoorMethods } from './worker/methods'
import { createDoorNavPublisher, type DoorNavPublisher, NAV_REFRESH_MS } from './worker/nav'
import { createCanvasService } from './worker/service'
import { createBoardStore } from './worker/store'
import { type CanvasTool, createCanvasTools } from './worker/tools'

export type CanvasWorkerOptions = {
  now?: () => number
  /** Stands in for the hidden page, for a test. */
  geometry?: GeometryClient
}

export function activate(studio: MainHost, options: CanvasWorkerOptions = {}) {
  const now = options.now ?? Date.now
  const geometry = options.geometry ?? createGeometryClient(studio)
  const nav = createDoorNavPublisher({
    setDoorNav: (door, list) => studio.setDoorNav(door, list),
    listBoards: () => service.listBoards(),
    now,
  })
  const service = createCanvasService({
    store: createBoardStore(studio.getModuleDataDir()),
    geometry,
    now,
    emit: <S extends keyof CanvasSignals>(topic: S, payload: CanvasSignals[S]) => {
      studio.emit(topic, payload)
      // A board that was made, renamed, deleted or drawn on moves in the list.
      if (topic === 'boards.changed' || topic === 'board.changed') nav.changed()
    },
  })
  studio.registerMethods(settledMethods(createDoorMethods(service, now), nav))
  studio.registerMcpTools(createCanvasTools(service).map((tool) => settledTool(tool, nav)))
  let refresh: ReturnType<typeof setInterval> | null = null
  studio.onStartup(async () => {
    // Wake the hidden page now rather than in the first tool call, which has
    // 30 s in all: the editor's cold start and its fonts take a good part of
    // that. Not awaited, so that the worker is ready at once.
    void geometry.warm()
    // BuildDog keeps only the list that the worker set since it started.
    await nav.publish()
    refresh = setInterval(() => void nav.publish(), NAV_REFRESH_MS)
    // The worker's channel to BuildDog keeps it running, not this timer.
    refresh.unref()
  })
  studio.onShutdown(() => {
    if (refresh !== null) clearInterval(refresh)
  })
  return service
}

/** The door's methods, each of which sends the list that it changed before it answers. */
function settledMethods(
  methods: ModuleMethodRegistrations<CanvasMethods>,
  nav: DoorNavPublisher,
): ModuleMethodRegistrations<CanvasMethods> {
  const settled: Record<string, unknown> = {}
  for (const [name, method] of Object.entries(methods)) {
    const handler = method.handler as (...args: unknown[]) => unknown
    settled[name] = {
      ...method,
      handler: async (...args: unknown[]) => {
        try {
          return await handler(...args)
        } finally {
          await nav.settle()
        }
      },
    }
  }
  return settled as ModuleMethodRegistrations<CanvasMethods>
}

/** An agent's tool, which sends the list that it changed before it answers. */
function settledTool(tool: CanvasTool, nav: DoorNavPublisher): CanvasTool {
  return {
    ...tool,
    handler: async (args, context) => {
      try {
        return await tool.handler(args, context)
      } finally {
        await nav.settle()
      }
    },
  }
}
