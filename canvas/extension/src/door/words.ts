// Every word that the door shows, in one place.

export const words = {
  newBoard: 'New board',
  rename: 'Rename',
  delete: 'Delete',
  cancel: 'Cancel',
  agent: 'Agent',
  anAgentIsDrawing: 'An agent is drawing on this board.',
  deleteQuestion: (name: string) => `Delete “${name}”? It cannot be brought back.`,
  didNotOpen: (message: string) => `The board did not open. ${message}`,
  listDidNotLoad: (message: string) => `The boards did not load. ${message}`,
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** When a board last changed, as short as the sidebar wants it: "now", "5m", "3h", "2d", or a date. */
export function shortTime(at: number, now: number): string {
  const ago = Math.max(0, now - at)
  if (ago < MINUTE) return 'now'
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`
  const date = new Date(at)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en', sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short' })
}
