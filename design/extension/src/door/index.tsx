// The Design door's entry. BuildDog loads this file into the door's frame and
// calls `mount` with the frame's root element and the frame's `studio`.

import type { ExtensionMount } from '@builddog/extension-sdk'
import { App } from './App'
// biome-ignore lint/correctness/noUnusedImports: classic JSX compiles to h() and Fragment, which the linter does not count as uses.
import { h, render } from './h'
import { STYLES } from './styles'

export const mount: ExtensionMount = (root, studio) => {
  const style = root.ownerDocument.createElement('style')
  style.textContent = STYLES
  root.ownerDocument.head.append(style)

  const container = root.ownerDocument.createElement('div')
  container.style.height = '100%'
  root.append(container)

  let readied = false
  const onFirstPaint = () => {
    if (readied) return
    readied = true
    studio.ready()
  }

  render(<App studio={studio} onFirstPaint={onFirstPaint} />, container)

  return () => {
    render(null, container)
    container.remove()
    style.remove()
  }
}
