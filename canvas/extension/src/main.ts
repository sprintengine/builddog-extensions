// The Canvas worker: it keeps the machine's boards, serves the door's methods
// and the canvas_* tools, and asks the hidden page for everything that needs
// a document.

import type { MainHost } from '@builddog/extension-sdk'

import type { CanvasSignals } from './shared/contract'
import { createGeometryClient, type GeometryClient } from './worker/geometry'
import { createDoorMethods } from './worker/methods'
import { createCanvasService } from './worker/service'
import { createBoardStore } from './worker/store'
import { createCanvasTools } from './worker/tools'

export type CanvasWorkerOptions = {
  now?: () => number
  /** Stands in for the hidden page, for a test. */
  geometry?: GeometryClient
}

export function activate(studio: MainHost, options: CanvasWorkerOptions = {}) {
  const now = options.now ?? Date.now
  const geometry = options.geometry ?? createGeometryClient(studio)
  const service = createCanvasService({
    store: createBoardStore(studio.getModuleDataDir()),
    geometry,
    now,
    emit: <S extends keyof CanvasSignals>(topic: S, payload: CanvasSignals[S]) => studio.emit(topic, payload),
  })
  studio.registerMethods(createDoorMethods(service, now))
  studio.registerMcpTools(createCanvasTools(service))
  // Wake the hidden page now rather than in the first tool call, which has
  // 30 s in all: the editor's cold start and its fonts take a good part of
  // that. Not awaited, so that the worker is ready at once.
  studio.onStartup(() => {
    void geometry.warm()
  })
  return service
}
