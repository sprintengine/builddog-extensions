// The Canvas door's entry. BuildDog loads this file into the door's frame and
// calls `mount` with the frame's root element and the frame's `studio`.

import type { ExtensionMount } from '@builddog/extension-sdk'

import { createRoot, EXCALIDRAW_CSS, React } from '../vendor/excalidraw'
import { App } from './App'
import { createDoorClient } from './client'
import { keepGestureThroughFocus } from './focusGesture'
import { STYLES } from './styles'

/** A name for this door that no other door shares, which the worker puts on the signals that its commits cause. */
function doorId(): string {
  const bytes = new Uint8Array(8)
  crypto.getRandomValues(bytes)
  return `d${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

export const mount: ExtensionMount = (root, studio) => {
  const document = root.ownerDocument
  const styles = [EXCALIDRAW_CSS, STYLES].map((text) => {
    const style = document.createElement('style')
    style.textContent = text
    document.head.append(style)
    return style
  })

  // Before the editor mounts, so that this listener runs ahead of the editor's.
  const releaseFocus = document.defaultView ? keepGestureThroughFocus(document.defaultView) : () => {}

  const container = document.createElement('div')
  container.style.height = '100%'
  root.style.height = '100%'
  root.append(container)

  let readied = false
  const onFirstPaint = () => {
    if (readied) return
    readied = true
    studio.ready()
  }

  const reactRoot = createRoot(container)
  reactRoot.render(
    React.createElement(App, { studio, client: createDoorClient(studio), door: doorId(), onFirstPaint }),
  )

  return () => {
    reactRoot.unmount()
    releaseFocus()
    container.remove()
    for (const style of styles) style.remove()
  }
}
