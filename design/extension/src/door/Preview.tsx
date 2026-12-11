// One preview, drawn into a shadow root on an element of the door rather than
// into a frame of its own. The door's frame is already the sandbox that keeps a
// system's CSS away from BuildDog: it runs no injected script, and the worker
// has removed scripts and event handlers from the markup. The shadow root keeps
// the system's CSS and the door's apart, and it grows to its content, so there
// is nothing to measure.

// biome-ignore lint/correctness/noUnusedImports: classic JSX compiles to h() and Fragment, which the linter does not count as uses.
import { h, useLayoutEffect, useRef } from './h'
import { type Mode, escapeAttribute } from './state'

export function Preview({
  css,
  html,
  mode,
  className,
}: {
  /** The whole style sheet, from `previewCss`. */
  css: string
  /** The markup to draw, already prepared. */
  html: string
  mode: Mode
  className?: string
}) {
  // A div, because a shadow root can be attached only to a few kinds of element.
  const host = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
    // The system's tokens key off `data-mode`: its emitted tokens on the host,
    // and its components' own `[data-mode="dark"]` rules on the wrapper inside.
    root.innerHTML = `<style>${css}</style><div class="preview-root" data-mode="${escapeAttribute(mode)}">${html}</div>`
  }, [css, html, mode])

  return (
    <div ref={host} className={className} data-mode={mode === 'dark' ? 'dark' : undefined} />
  )
}
