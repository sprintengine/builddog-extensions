// What the door draws with: Preact from the vendored standalone build, and the
// `Fragment` that classic JSX compiles `<>` to. The standalone build does not
// export Preact's own Fragment, so this one stands in for it. Preact draws a
// component that returns its children exactly as it draws a Fragment.

import type { ComponentChildren } from './vendor/standalone.module.js'

export {
  h,
  render,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from './vendor/standalone.module.js'
export type { ComponentChildren, JSX } from './vendor/standalone.module.js'

export function Fragment(props: { children?: ComponentChildren }): ComponentChildren {
  return props.children
}
