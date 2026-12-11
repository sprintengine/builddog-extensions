// Types for the standalone build of htm and Preact beside this file. The build
// holds Preact 10 and its hooks, so its exports take Preact's own types. The
// `preact` package is a dev dependency for these types only: nothing in the
// frame imports it at run time.

import type { VNode } from 'preact'

export { Component, createContext, h, render } from 'preact'
export {
  useCallback,
  useContext,
  useDebugValue,
  useEffect,
  useErrorBoundary,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'preact/hooks'
export type { ComponentChildren, JSX, VNode } from 'preact'

/** htm's tagged template, bound to `h`. The door writes JSX instead. */
export declare const html: (strings: TemplateStringsArray, ...values: unknown[]) => VNode | VNode[]
