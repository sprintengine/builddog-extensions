// The Sprint Engine door's entry. BuildDog loads this file into the door's
// frame and calls `mount` with the frame's root element and the frame's
// `studio`. The board fills the window, and its projects and their features
// are listed in BuildDog's sidebar.

import type { ExtensionMount } from '@builddog/extension-sdk'

import { createDoorApp } from './app'
import { STYLES } from './styles'
import { createView } from './view'

export const mount: ExtensionMount = (root, studio) => {
  const document = root.ownerDocument
  const style = document.createElement('style')
  style.textContent = STYLES
  document.head.append(style)
  root.style.height = '100%'

  const app = createDoorApp(studio)
  const view = createView(root, app)
  let readied = false
  const unsubscribe = app.subscribe(() => {
    if (readied || !view.drawn()) return
    readied = true
    studio.ready()
  })
  void app.start().finally(() => {
    // A board that could not be read still says so, and the window stops waiting for it.
    if (!readied) {
      readied = true
      studio.ready()
    }
  })

  return () => {
    unsubscribe()
    app.stop()
    view.dispose()
    style.remove()
  }
}
