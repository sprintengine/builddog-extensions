// The door's rows in BuildDog's sidebar: every project first, then each
// project by name, each with its progress. While a project or one of its
// features is chosen, that project's features follow under its name, and the
// row at the top makes a new feature in it.

import type { ExtensionDoorNav, ExtensionDoorNavItem } from '@builddog/extension-sdk'

import { type DoorFilter, EVERY } from '../contract'
import { words } from './words'

/** The most rows that the sidebar takes. */
const NAV_MAX_ROWS = 1000

/** The key of the project that a filter shows, or empty for every project. */
export function projectOfFilter(filter: string, filters: readonly DoorFilter[]): string {
  if (filter === EVERY) return ''
  return filters.find((row) => row.key === filter)?.project ?? ''
}

export function boardNav(filters: readonly DoorFilter[], filter: string): ExtensionDoorNav {
  const project = projectOfFilter(filter, filters)
  const projectName = filters.find((row) => !row.feature && row.project === project && project !== '')?.name
  const items: ExtensionDoorNavItem[] = []
  for (const row of filters) {
    if (row.feature && row.project !== project) continue
    items.push({
      id: row.key,
      label: row.name,
      detail: row.words,
      ...(row.feature && projectName ? { section: projectName } : {}),
    })
  }
  return {
    items: items.slice(0, NAV_MAX_ROWS),
    selected: filter,
    ...(project ? { create: { label: words.newFeature } } : {}),
  }
}
