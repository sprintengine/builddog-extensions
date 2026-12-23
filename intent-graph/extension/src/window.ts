// Which of a chat's items a panel is sent. A panel's data has a size, and a
// timeline a number of items, so a long chat shows a part of itself: its newest
// items, or the earlier ones that somebody went back to.

import type { TimelineItem } from '@builddog/extension-sdk/surfaces'

import { measure } from './size'

/** The most items that are sent. A Timeline draws 2,000, and the headers that a part needs come on top. */
export const MAX_ITEMS = 1_800
/** How many items one press goes back over, when they are held already. */
export const STEP_BACK = 200

/** Where the part starts, and whether it stays there rather than follow the newest item. */
export type Part = { from: string | null; stays: boolean }

export const NEWEST: Part = { from: null, stays: false }

export type Shown = {
  items: TimelineItem[]
  part: Part
  /** How many held items come before the part, and after it. */
  before: number
  after: number
}

/** The headers over the first items that the part itself leaves out, so that no step loses its sub-agent. */
function withHeaders(all: readonly TimelineItem[], start: number, end: number): TimelineItem[] {
  const shown = all.slice(start, end)
  if (start === 0) return shown
  const known = new Map(all.map((item, index) => [item.key, index]))
  const missing = new Set<number>()
  for (const item of shown)
    for (let over = item.branch; over !== undefined; ) {
      const at = known.get(over)
      if (at === undefined || at >= start || missing.has(at)) break
      missing.add(at)
      over = all[at]?.branch
    }
  return [...[...missing].sort((a, b) => a - b).map((at) => all[at] as TimelineItem), ...shown]
}

export function showPart(all: readonly TimelineItem[], part: Part, maxSize: number, maxItems = MAX_ITEMS): Shown {
  // Room for the headers that a part may need on top of its own items.
  const room = maxSize * 0.95
  const sizes = all.map(measure)
  const found = part.from === null ? 0 : all.findIndex((item) => item.key === part.from)
  const start = Math.max(0, found)

  let end = start
  let size = 0
  while (end < all.length && end - start < maxItems && size + (sizes[end] as number) <= room) size += sizes[end++] as number
  if (end === all.length || (part.stays && found >= 0))
    return {
      items: withHeaders(all, start, end),
      // A part that starts at the first item goes on starting there when an earlier one joins.
      part: { from: start === 0 ? null : (all[start]?.key ?? null), stays: end < all.length },
      before: start,
      after: all.length - end,
    }

  // The newest items no longer fit. More is let go than has to be, so that the start does not move with every new item.
  let first = all.length
  size = 0
  while (first > 0 && all.length - first < maxItems * 0.75 && size + (sizes[first - 1] as number) <= room * 0.75)
    size += sizes[--first] as number
  return {
    items: withHeaders(all, first, all.length),
    part: { from: all[first]?.key ?? null, stays: false },
    before: first,
    after: 0,
  }
}
