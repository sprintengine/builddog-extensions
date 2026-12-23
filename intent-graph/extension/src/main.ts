// The worker. BuildDog loads this file in a Node process of its own and calls
// `activate` with a `studio` for this extension.
//
// It runs in the background (`background: true` in extension.json), because
// BuildDog refuses what an on-demand worker asks for outside a call: it could
// not notice that a chat started while the panel was open, nor keep the titles
// that a model answered with. While nobody has the panel open it follows no chat
// and has no timer running.

import { getActivityService, getModuleStorage, getTextGenerationService, type MainHost } from '@builddog/extension-sdk'

import { createGraphPanel, type GraphOptions, type GraphPanel } from './panel'

export type WorkerOptions = Pick<GraphOptions, 'sweepMs' | 'lingerMs' | 'drawMs' | 'revealMs' | 'gatherMs' | 'itemsRoom' | 'log'>

export function createWorker(studio: MainHost, options: WorkerOptions = {}): GraphPanel | null {
  // A BuildDog that cannot serve a surface throws when one is registered, so the worker asks first.
  if (!studio.supports('surface-panels')) return null
  let shortTitles = false
  const graph = createGraphPanel({
    // An older BuildDog keeps no steps, and the panel says so.
    activity: studio.supports('activity-steps') ? getActivityService(studio) : null,
    storage: getModuleStorage(studio),
    generation: studio.supports('text-generation') ? getTextGenerationService(studio) : null,
    shortTitles: () => shortTitles,
    ...options,
  })
  studio.registerPanels([graph.panel])

  const setTitles = (value: unknown): void => {
    if (shortTitles === (value === true)) return
    shortTitles = value === true
    graph.settingsChanged()
  }
  void Promise.resolve(studio.getModuleAppState('shortTitles')).then(setTitles, () => undefined)
  const stops = [studio.watchModuleAppState((values) => setTitles(values.shortTitles))]
  if (studio.supports('events')) {
    const heard = studio.events.on('agent.status.changed', (agent) => {
      if (agent.where === 'chat') graph.chatsChanged(agent.workspaceId)
    })
    stops.push(() => heard.dispose())
  }
  studio.onShutdownBegin(() => {
    for (const stop of stops) stop()
    graph.close()
  })
  return graph
}

export function activate(studio: MainHost): void {
  createWorker(studio)
}
