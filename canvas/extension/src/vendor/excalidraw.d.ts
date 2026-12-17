// Types for the bundle beside this file, which scripts/vendor-excalidraw.mjs
// builds from the editor package and React. The packages are dev dependencies
// for these types only: nothing in a frame imports them at run time.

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

/** The editor's stylesheet, for a <style> element. */
export declare const EXCALIDRAW_CSS: string
