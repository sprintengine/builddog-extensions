// A few lines that build the door's elements. Every piece of text goes in as
// text, never as markup, because agents wrote most of it.

type Child = Node | string | null | undefined | false
type Props = {
  class?: string
  text?: string
  title?: string
  hidden?: boolean
  attrs?: Record<string, string>
  on?: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void }
}

export type Make = <K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props, ...children: Child[]) => HTMLElementTagNameMap[K]

export function maker(doc: Document): Make {
  return (tag, props = {}, ...children) => {
    const element = doc.createElement(tag)
    if (props.class) element.className = props.class
    if (props.text !== undefined) element.textContent = props.text
    if (props.title) element.title = props.title
    if (props.hidden) element.hidden = true
    for (const [name, value] of Object.entries(props.attrs ?? {})) element.setAttribute(name, value)
    for (const [name, listener] of Object.entries(props.on ?? {})) element.addEventListener(name, listener as EventListener)
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue
      element.append(typeof child === 'string' ? doc.createTextNode(child) : child)
    }
    return element
  }
}

/**
 * Runs `submit` when Enter is pressed in `field`. The door's frame may not
 * submit a form, so a form's submit event never fires there, and a field
 * confirms itself instead.
 */
export function onEnter(field: HTMLInputElement, submit: () => void): void {
  field.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.isComposing) return
    event.preventDefault()
    submit()
  })
}

/** A select's options, with the one whose value is `value` chosen. */
export function fillSelect(
  make: Make,
  select: HTMLSelectElement,
  options: ReadonlyArray<{ value: string; label: string; disabled?: boolean }>,
  value: string,
): void {
  const same =
    select.options.length === options.length &&
    options.every((option, at) => {
      const existing = select.options[at]
      return existing && existing.value === option.value && existing.textContent === option.label && existing.disabled === Boolean(option.disabled)
    })
  if (!same) {
    select.replaceChildren(
      ...options.map((option) => {
        const element = make('option', { text: option.label })
        element.value = option.value
        if (option.disabled) element.disabled = true
        return element
      }),
    )
  }
  if (select.value !== value) select.value = value
}
