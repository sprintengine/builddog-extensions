// What the Quote button puts in the chat's message box. BuildDog refuses a text
// that is too long whole, so it is cut here and a press never fails.

import { cut } from './text'

/** BuildDog's limit in characters. */
const QUOTE_MAX = 8_000
/** Its other limit, 40,000, is on the text as an address spells it, with a little for what goes around it. */
const SPELLED_MAX = 39_000

const spelled = (text: string): number => new URLSearchParams({ quote: text }).toString().length

/** Somebody's own words, then a line of what was done; empty when there are neither. */
export function quoteOf(words: string, done = ''): string {
  const end = words && done ? `\n\n${done}` : done
  let start = cut(words, QUOTE_MAX - end.length)
  while (spelled(start + end) > SPELLED_MAX) start = cut(start, Math.floor(start.length * 0.9))
  return start + end
}
