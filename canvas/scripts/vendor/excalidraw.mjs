// What the door and the hidden page take from the editor package, and the one
// React that both the package and the door draw with.

import * as React from 'react'

export { React }
export { createRoot } from 'react-dom/client'
export {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  Excalidraw,
  exportToBlob,
  isElementLink,
  MainMenu,
  reconcileElements,
  restoreElements,
} from '@excalidraw/excalidraw'
export { default as EXCALIDRAW_CSS } from '@excalidraw/excalidraw/index.css'
