// The door's list in BuildDog's sidebar: one row for each project that holds a
// design system, named by the system and, under it, by its project and
// version, with how many of its entries are new. A row at the top adds a
// system to a project. The door sets the rows with `studio.nav.set` and hears
// them pressed with `studio.on('nav.select')` and `studio.on('nav.create')`.

import type { ExtensionDoorNav, ExtensionMountContext } from '@builddog/extension-sdk'

import { type RailEntry, railLine, railTitle } from './state'
import { words } from './words'

/** The most rows that the sidebar takes, and the longest text of a row. */
const NAV_MAX_ROWS = 1000
const NAV_MAX_TEXT = 200

const short = (text: string): string => (text.length <= NAV_MAX_TEXT ? text : `${text.slice(0, NAV_MAX_TEXT - 1)}…`)

/** A short, stable hash of a text (FNV-1a), in base 36. */
function hash(text: string): string {
  let value = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    value ^= text.charCodeAt(i)
    value = Math.imul(value, 0x01000193) >>> 0
  }
  return value.toString(36)
}

/**
 * A row's id: the system's folder, or, for a folder whose path is longer than
 * the sidebar takes, the start of the path with a hash of the whole of it.
 */
export function navId(path: string): string {
  return path.length <= NAV_MAX_TEXT ? path : `${path.slice(0, NAV_MAX_TEXT - 10)}#${hash(path)}`
}

/** The system's folder that a row's id stands for, or null when no listed system has it. */
export function pathOfNavId(entries: readonly RailEntry[], id: string): string | null {
  return entries.find((entry) => navId(entry.id) === id)?.id ?? null
}

/**
 * The list as the sidebar draws it. `selected` is the row of the system on
 * screen, or null while the add screen is open. A row's line names its
 * project, or says what is wrong with a system that cannot be read.
 */
export function designNav(
  entries: readonly RailEntry[],
  newCounts: Readonly<Record<string, number>>,
  selected: string | null,
): ExtensionDoorNav {
  return {
    items: entries.slice(0, NAV_MAX_ROWS).map((entry) => {
      const count = newCounts[entry.id] ?? 0
      const line = railLine(entry)
      return {
        id: navId(entry.id),
        label: short(railTitle(entry)),
        detail: short(count > 0 ? words.lineWithNew(line, count) : line),
      }
    }),
    selected: selected !== null && entries.some((entry) => entry.id === selected) ? navId(selected) : null,
    create: { label: words.newDesignSystem },
  }
}

/**
 * Hears the person press the door's rows: a row selects its system, by the
 * system's folder, and the create row opens the add screen. `entries` answers
 * the systems listed now. Answers what stops listening.
 */
export function listenToNav(
  studio: Pick<ExtensionMountContext, 'on'>,
  entries: () => readonly RailEntry[],
  handlers: { select(path: string): void; create(): void },
): () => void {
  const heard = [
    studio.on('nav.select', ({ id }) => {
      const path = pathOfNavId(entries(), id)
      if (path !== null) handlers.select(path)
    }),
    studio.on('nav.create', () => handlers.create()),
  ]
  return () => {
    for (const each of heard) each.dispose()
  }
}
