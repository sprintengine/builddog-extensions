// The hidden page's entry. Nobody sees this page: BuildDog loads it when the
// worker first calls it, and every drawing operation that needs a document
// happens here. That covers measuring a label, fastening an arrow to a shape,
// importing a diagram from text and drawing a picture of the board.
//
// It mounts one editor off-screen so that the scene fonts reach
// `document.fonts`, then serves the worker's requests. A request that arrives
// before the fonts have landed waits for them, because a label measured in a
// fallback face would be sized wrong in the file for good.

import type { HiddenPageStudio } from '@builddog/extension-sdk'

import { EXCALIDRAW_CSS } from '../vendor/excalidraw'
import { type BootstrapReport, bootstrapCanvasWorker } from './bootstrap'
import { createRequestHandler } from './handleRequest'
import { createLibraryBridge } from './libraryBridge'
import { createPageMethods } from './serve'

// Fixed at 800 by 600 and parked far off-screen. The size is arbitrary but
// must be non-zero and stable: the editor reads it once on mount, and an
// editor in a `display: none` subtree measures every glyph as zero.
const HOST_STYLE = 'position:fixed;left:-10000px;top:-10000px;width:800px;height:600px;pointer-events:none;'

export function mount(root: HTMLElement, studio: HiddenPageStudio) {
  const document = root.ownerDocument
  const style = document.createElement('style')
  style.textContent = EXCALIDRAW_CSS
  document.head.append(style)
  const host = document.createElement('div')
  host.setAttribute('style', HOST_STYLE)
  root.append(host)

  const handleRequest = createRequestHandler(createLibraryBridge())
  const ready: Promise<BootstrapReport> = bootstrapCanvasWorker(host).then((report) => {
    for (const problem of report.errors) console.warn('[canvas geometry]', problem)
    return report
  })

  const served = studio.serve(createPageMethods(handleRequest, ready))

  return () => {
    served.dispose()
    host.remove()
    style.remove()
  }
}
