// What is held of one chat: the newest turns, which BuildDog keeps up to date,
// and the pages of earlier turns that somebody asked for.

import type { ActivityStepItems, ActivityStepsPage } from '@builddog/extension-sdk'

type Item = { id: string }
type ListName = keyof ActivityStepItems
const LISTS = ['turns', 'messages', 'steps', 'lanes'] as const satisfies readonly ListName[]

/**
 * What an earlier page says of an item that both pages hold. The newer page
 * says how the item goes on, so nothing else is taken from the earlier one: a
 * reply that the newer page no longer has is gone.
 */
const BEGINNINGS = ['turnId', 'parentId', 'stepId', 'startedAt', 'name', 'kind', 'model'] as const

function begun<T extends Item>(newer: T, older: T): T {
  const filled = { ...newer } as Record<string, unknown>
  const from = older as unknown as Record<string, unknown>
  for (const field of BEGINNINGS) if (filled[field] == null && from[field] != null) filled[field] = from[field]
  return filled as T
}

export type ChatLog = {
  /** A snapshot replaces everything that is held, the earlier pages too. */
  snapshot(page: ActivityStepsPage): void
  /** Whole items, each in place of the one with its id. */
  change(items: ActivityStepItems): void
  /** The page before the earliest one that is held. */
  earlier(page: ActivityStepsPage): void
  /** Where the page before the earliest one starts; null when there is none. */
  before(): number | null
  /** Everything held, oldest first in each list. */
  read(): ActivityStepItems
}

export function createLog(): ChatLog {
  let live: ActivityStepItems = { turns: [], messages: [], steps: [], lanes: [] }
  let pages: ActivityStepItems[] = []
  let cursor: number | null = null

  function joined<T extends Item>(name: ListName): T[] {
    const found = new Map<string, T>()
    // From the newest page back, so that an item is the newest page's and an earlier one only fills it in.
    const lists = [live, ...pages].map((page) => page[name] as unknown as T[])
    for (const list of lists)
      for (const item of list) {
        const newer = found.get(item.id)
        found.set(item.id, newer ? begun(newer, item) : item)
      }
    const order = new Set(lists.reverse().flatMap((list) => list.map((item) => item.id)))
    return [...order].map((id) => found.get(id) as T)
  }

  return {
    snapshot(page) {
      live = { turns: [...page.turns], messages: [...page.messages], steps: [...page.steps], lanes: [...page.lanes] }
      pages = []
      cursor = page.before
    },
    change(items) {
      for (const name of LISTS) {
        const held = live[name] as Item[]
        const places = new Map(held.map((item, index) => [item.id, index]))
        for (const item of items[name] as Item[]) {
          const at = places.get(item.id)
          if (at === undefined) places.set(item.id, held.push(item) - 1)
          else held[at] = item
        }
      }
    },
    earlier(page) {
      pages.push(page)
      cursor = page.before
    },
    before: () => cursor,
    read: () => ({
      turns: joined('turns'),
      messages: joined('messages'),
      steps: joined('steps'),
      lanes: joined('lanes'),
    }),
  }
}
