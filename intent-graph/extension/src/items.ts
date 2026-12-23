// A chat's steps as the items of a timeline, in the order that they happened.
//
// Nothing is worked out that the app did not record. A step whose test failed is
// a step that ran a failing test, and not a failed step, and no step is drawn as
// a dead end, because the app does not know which work was given up.

import type {
  ActivityCallKind,
  ActivityLane,
  ActivityMessage,
  ActivityStep,
  ActivityStepItems,
  ActivityTurn,
} from '@builddog/extension-sdk'
import type { TimelineItem } from '@builddog/extension-sdk/surfaces'

import { LINE_MAX, plain, plural } from './text'

/** What an item stands for. Its key names it, so that a press can find it again. */
export type Ref = { type: 'step' | 'message' | 'lane' | 'turn'; id: string }

const PREFIX = { step: 's', message: 'm', lane: 'l', turn: 't' } as const

export const keyOf = (type: Ref['type'], id: string): string => `${PREFIX[type]}:${id}`

export function refOf(key: string): Ref | null {
  const type = (Object.keys(PREFIX) as Ref['type'][]).find((each) => key.startsWith(`${PREFIX[each]}:`))
  return type ? { type, id: key.slice(2) } : null
}

const ICONS: Record<ActivityCallKind, string> = {
  file_edit: 'edit',
  file_write: 'edit',
  command: 'terminal',
  subagent: 'agent',
  web: 'link',
  search: 'search',
  file_read: 'file',
  list: 'folder',
  mcp: 'extension',
  todo: 'notes',
  other: 'spark',
}

/** The glyph of the work that most of a step's calls did. Of two that did as much, the one that comes first above. */
export function iconOf(step: ActivityStep): string {
  const counts = new Map<string, number>()
  for (const call of step.calls) counts.set(ICONS[call.kind], (counts.get(ICONS[call.kind]) ?? 0) + 1)
  let best: string = ICONS.other
  let most = 0
  for (const icon of new Set(Object.values(ICONS)))
    if ((counts.get(icon) ?? 0) > most) {
      best = icon
      most = counts.get(icon) ?? 0
    }
  return best
}

/** Why the agent took a step, in its own words. */
export const wordsOf = (step: ActivityStep): string | undefined => step.said ?? step.thought

const lines = (from: { added?: number; removed?: number }) => ({
  ...(from.added ? { added: from.added } : {}),
  ...(from.removed ? { removed: from.removed } : {}),
})

const times = (from: { startedAt?: number; endedAt?: number }) => ({
  ...(from.startedAt === undefined ? {} : { startedAt: from.startedAt }),
  ...(from.endedAt === undefined ? {} : { endedAt: from.endedAt }),
})

function stepItem(step: ActivityStep, title: string | undefined): TimelineItem {
  const words = plain(wordsOf(step) ?? '')
  const summary = plain(step.summary, LINE_MAX - 20) || 'Worked'
  const failed = step.failed > 0 ? `${step.failed} failed` : ''
  const description = words ? [summary, failed].filter(Boolean).join(', ') : failed
  return {
    key: keyOf('step', step.id),
    title: (words && title) || words || summary,
    ...(description ? { description } : {}),
    icon: iconOf(step),
    state: step.state,
    ...lines(step),
    ...times(step),
  }
}

function messageItem(message: ActivityMessage): TimelineItem {
  return {
    key: keyOf('message', message.id),
    kind: 'note',
    title: plain(message.text) || (message.images ? plural(message.images, 'picture') : 'An empty message'),
    ...(message.at === undefined ? {} : { startedAt: message.at }),
  }
}

function laneItem(lane: ActivityLane): TimelineItem {
  const description = lane.state === 'failed' ? plain(lane.error ?? '', LINE_MAX) : lane.state === 'stopped' ? 'Stopped' : ''
  return {
    key: keyOf('lane', lane.id),
    kind: 'branch',
    title: plain(lane.name ?? '') || plain(lane.kind ?? '') || 'Sub-agent',
    icon: 'agent',
    ...(description ? { description } : {}),
    ...(lane.state === 'running' || lane.state === 'failed' ? { state: lane.state } : {}),
    ...(lane.state === 'completed' ? { state: 'done' as const } : {}),
    ...times(lane),
  }
}

export const STOPPED = 'Stopped before it finished'

/** How a turn ended, or what the agent is saying now; null when the steps already say it all. */
function turnItem(turn: ActivityTurn): TimelineItem | null {
  const key = keyOf('turn', turn.id)
  const reply = plain(turn.reply ?? '')
  if (turn.state === 'running') {
    const now = reply || plain(turn.thought ?? '')
    return now ? { key, title: now, icon: 'chat', state: 'running' } : null
  }
  if (turn.state === 'failed') {
    const error = plain(turn.error ?? '', LINE_MAX)
    return reply
      ? { key, title: reply, state: 'failed', ...(error ? { description: error } : {}) }
      : { key, title: error || 'The agent could not finish', state: 'failed' }
  }
  // The person's next message joined the work, which goes on in the next turn.
  if (turn.steered) return reply ? { key, title: reply, icon: 'chat', state: 'done' } : null
  if (turn.state === 'interrupted')
    return reply ? { key, title: reply, description: STOPPED, icon: 'stop' } : { key, title: STOPPED, icon: 'stop' }
  return reply ? { key, title: reply, description: 'Replied', icon: 'chat', state: 'done' } : null
}

type Placed = { item: TimelineItem; at: number; turn: number; rank: number }

/** Where items of the same moment stand: a message, the step it led to, the sub-agents that the step started, and the reply. */
const RANK = { message: 0, step: 1, lane: 2, turn: 1_000 } as const

/** Every item of a chat, oldest first. `titleOf` answers a short title for a step, when one was written. */
export function timelineItems(
  held: ActivityStepItems,
  titleOf: (stepId: string) => string | undefined = () => undefined,
): TimelineItem[] {
  const lanes = new Map(held.lanes.map((lane) => [lane.id, lane]))
  const steps = new Map(held.steps.map((step) => [step.id, step]))
  const placed: Placed[] = []

  /** How many sub-agents stand over a lane. One that started itself, which only bad data says, stops the walk. */
  const depthOf = (id: string): number => {
    const seen = new Set<string>()
    for (let at: string | null = id; at !== null && !seen.has(at); at = lanes.get(at)?.parentId ?? null) seen.add(at)
    return seen.size - 1
  }
  const branch = (laneId: string | null) =>
    laneId !== null && lanes.has(laneId) ? { branch: keyOf('lane', laneId) } : {}

  // When each turn started. One with no time starts no earlier than all that came before it.
  const places = new Map(held.turns.map((turn, index) => [turn.id, index]))
  const starts: number[] = []
  let latest = 0
  for (const turn of held.turns) {
    starts.push(turn.startedAt ?? latest)
    latest = Math.max(latest, turn.startedAt ?? 0, turn.endedAt ?? 0)
  }
  const turnOf = (turnId: string | null): number => (turnId === null ? -1 : (places.get(turnId) ?? -1))

  /** The last moment heard of on each line of work, for an item that has no time of its own. */
  const lastOn = new Map<string | null, number>()
  /** The last moment that each turn's own agent did something. */
  const lastIn = new Map<string, number>()
  const stepAt = new Map<string, number>()
  const firstIn = new Map<string, number>()
  for (const step of held.steps) {
    const lane = step.laneId === null ? undefined : lanes.get(step.laneId)
    const turn = turnOf(step.turnId)
    const begin = lane?.startedAt ?? starts[turn] ?? 0
    const at = step.startedAt ?? Math.max(lastOn.get(step.laneId) ?? 0, begin)
    lastOn.set(step.laneId, at)
    stepAt.set(step.id, at)
    if (step.laneId !== null && !firstIn.has(step.laneId)) firstIn.set(step.laneId, at)
    if (step.laneId === null && step.turnId !== null)
      lastIn.set(step.turnId, Math.max(lastIn.get(step.turnId) ?? 0, at, step.endedAt ?? 0))
    placed.push({
      item: { ...stepItem(step, titleOf(step.id)), ...branch(step.laneId) },
      at,
      turn,
      rank: step.laneId === null ? RANK.step : RANK.lane + depthOf(step.laneId) * 2 + 1,
    })
  }

  for (const lane of held.lanes) {
    const from = lane.stepId === null ? undefined : steps.get(lane.stepId)
    const at = Math.max(
      lane.startedAt ?? firstIn.get(lane.id) ?? starts[turnOf(lane.turnId)] ?? 0,
      from ? (stepAt.get(from.id) ?? 0) : 0,
    )
    placed.push({
      item: { ...laneItem(lane), ...branch(lane.parentId) },
      at,
      turn: turnOf(lane.turnId),
      rank: RANK.lane + depthOf(lane.id) * 2,
    })
  }

  let sent = 0
  for (const message of held.messages) {
    const turn = turnOf(message.turnId)
    const start = starts[turn]
    // A message is what opened its turn, whatever the clock of the device that sent it said.
    const at = message.at === undefined ? (start ?? Math.max(sent, latest)) : Math.min(message.at, start ?? message.at)
    sent = Math.max(sent, at)
    placed.push({ item: { ...messageItem(message), ...branch(message.laneId) }, at, turn, rank: RANK.message })
  }

  held.turns.forEach((turn, index) => {
    const item = turnItem(turn)
    if (!item) return
    const at = Math.max(turn.endedAt ?? 0, lastIn.get(turn.id) ?? 0, starts[index] ?? 0)
    placed.push({ item: { ...item, ...(at > 0 ? { startedAt: at } : {}) }, at, turn: index, rank: RANK.turn })
  })

  return placed.sort((a, b) => a.at - b.at || a.turn - b.turn || a.rank - b.rank).map(({ item }) => item)
}

/**
 * The key of the item that a timeline draws last, which is not always the last
 * item: a list keeps a branch's items together under its header.
 */
export function lastDrawn(items: readonly TimelineItem[]): string | null {
  const known = new Set(items.filter((item) => item.kind === 'branch').map((item) => item.key))
  const children = new Map<string | null, TimelineItem>()
  for (const item of items)
    children.set(item.branch !== undefined && item.branch !== item.key && known.has(item.branch) ? item.branch : null, item)
  let last = children.get(null)
  const seen = new Set<string>()
  while (last && !seen.has(last.key)) {
    seen.add(last.key)
    const inside: TimelineItem | undefined = last.kind === 'branch' ? children.get(last.key) : undefined
    if (!inside) break
    last = inside
  }
  return last?.key ?? null
}
