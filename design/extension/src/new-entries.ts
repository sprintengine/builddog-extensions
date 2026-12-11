// "New since you last looked", for the door's marker on a design-system entry.
//
// The rule has two halves:
//
//   seen before: an entry is new when it arrived after the last visit.
//   never seen:  only what arrived within the last NEW_FOR_DAYS days is new.
//                A system with 200 components that the person opens for the
//                first time must not light up 200 markers, but it should still
//                show the four that landed this week.
//
// Nothing here reads a clock or a store. `addedAt` comes from the worker's
// reader (git or the files' birth times) and `seenAt` from `systems.seen`, so
// the whole rule is one pure function. The worker and the door both import it.

/** How long "New" lasts, in days. BuildDog's model picker uses the same length. */
export const NEW_FOR_DAYS = 30

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The entry keys (`entryKey(group, entry)`) that arrived since the last visit.
 *
 * A date in the future counts as new: the clock moved, or a commit is dated
 * ahead, and "arrived after you last looked" is honestly yes. An entry with no
 * date, or a date that does not parse, is never marked, because "New" on
 * everything is the same as "New" on nothing.
 */
export function newEntryKeys(input: {
  /** Entry key to the ISO date that the entry arrived. Absent or empty means no markers. */
  addedAt: Readonly<Record<string, string>> | null | undefined
  /** The ISO date of the last visit to this system, or null when it was never opened. */
  seenAt: string | null | undefined
  now: Date
  days?: number
}): Set<string> {
  const marked = new Set<string>()
  if (!input.addedAt) return marked
  const seenMs = parseIso(input.seenAt)
  const nowMs = input.now.getTime()
  const windowMs = (input.days ?? NEW_FOR_DAYS) * DAY_MS
  for (const [key, iso] of Object.entries(input.addedAt)) {
    const addedMs = parseIso(iso)
    if (addedMs === null) continue
    if (seenMs !== null) {
      // Strictly after: an entry stamped at the moment of the visit was on screen during it.
      if (addedMs > seenMs) marked.add(key)
      continue
    }
    if (nowMs - addedMs < windowMs) marked.add(key)
  }
  return marked
}

function parseIso(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? null : parsed
}
