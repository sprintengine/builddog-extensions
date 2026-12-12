// The Reviews panel: a surface that the worker owns and every BuildDog client
// draws with its own controls. No code of the extension runs in a client. A
// press is a named action that reaches a handler here and is answered:
// applied when the handler returns, or refused with a sentence that the
// viewer shows.
//
// There is one list for the whole server. The shared model holds the reviews
// of every project that has reviews, and a filter in each viewer's own data
// chooses the project to show. It starts on the project of the workspace
// that the panel is open in, and can show every project. BuildDog keeps a
// shared model for each workspace, so the worker writes the list to the model
// of every workspace that has the panel open. Each workspace's list also
// names its own project, even before that project has a review.
//
// The review that a viewer opens is copied into that viewer's own data, under
// `/view/detail`, and written again whenever the review changes, so that a
// finding that a reviewer reports shows in every open drawer at once. The
// viewer's data holds at most 32 KiB, so it holds the findings' files and
// titles, and the full text of one finding at a time: the one that the viewer
// expanded. When even that would not fit, the text goes first (fitDetail).
//
// The worker loads as written, with its types stripped, so the layout is made
// with the builders rather than JSX.

import { AsyncResource } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { basename, dirname } from 'node:path'

import type { ModuleStorageService, ModuleWorkspaceGitInfoResult } from '@builddog/extension-sdk'
import {
  action,
  AgentIcon,
  AgentPicker,
  Badge,
  bind,
  Button,
  call,
  Checkbox,
  Collapsible,
  definePanel,
  Drawer,
  each,
  EmptyState,
  IconButton,
  Input,
  Link,
  List,
  ListItem,
  Markdown,
  RelativeTime,
  Row,
  Select,
  Separator,
  Spinner,
  Stack,
  SURFACE_PANEL_LIMITS,
  type SurfaceActionEvent,
  type SurfacePanel,
  type SurfaceViewWriter,
  Text,
} from '@builddog/extension-sdk/surfaces'

import type { Poster } from './github'
import {
  DEFAULT_REVIEWER,
  type Finding,
  isRunning,
  LIMITS,
  ordered,
  REVIEWERS_KEY,
  type Review,
  type ReviewRow,
  SEND_AGENT_KEY,
  SEVERITIES,
  type Severity,
  type Subject,
  subjectName,
} from './model'
import type { Projects } from './projects'
import type { Reviews } from './reviews'
import * as read from './validate'

export const PANEL_ID = 'reviews'

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

const SEVERITY_TONE: Record<Severity, Tone> = { high: 'danger', medium: 'warning', low: 'neutral', nit: 'neutral' }

/** The filter's value that shows every project. A project's own value is never this. */
const ALL = 'all'

// ── What the shared model and each view hold ────────────────────────────────

/** A review's row in the list: what was reviewed, by whom, where it stands and what is open. */
type RowData = {
  key: string
  project: string
  projectName: string
  id: string
  title: string
  standing: string
  tone: Tone
  /** An agent without a model has none: an empty one would be refused. */
  agents: Array<{ key: string; cli: string; model?: string }>
  counts: Array<{ key: string; text: string; tone: Tone }>
  createdAt: number
}

/** For the filter's value: how many reviews it has, what to say when it has none, and what the list leaves out. */
type FilterData = { key: string; count: number; empty: string; more: string }

export type SharedModel = {
  /** Whether there is more than one project, and so a filter to show. */
  several: boolean
  /** The filter's options: every project, then each project by name. */
  projects: Array<{ value: string; label: string }>
  filters: FilterData[]
  reviews: RowData[]
}

type AgentChoice = read.AgentChoice

/** One finding in the open review, as the drawer draws it. */
type FindingData = {
  id: string
  first: boolean
  severity: Severity
  tone: Tone
  file: string
  line: number
  /** `12`, or `12-14`. */
  lines: string
  title: string
  /** The reviewer that reported it, by its place in the review's reviewers, or -1. */
  reviewer: number
  sent: boolean
  posted: boolean
  /** The review on the pull request that the finding went in, or nothing when GitHub did not say or it would not fit. */
  postedUrl: string
  checked: boolean
  expanded: boolean
  /** The start of what the reviewer wrote, on one line: the expander's title. */
  preview: string
  /** The rest is empty unless the finding is expanded. */
  detail: string
  failure: string
  suggestion: string
}

export type DetailData = {
  key: string
  /** Why the last send or post of the review failed after its press was answered, or nothing. Every viewer sees it. */
  notice: string
  /** Where the review stands, in a full sentence, when its badge in the list leaves out what matters, or nothing. */
  standing: string
  /** Whether the viewer is in the review's own checkout, where its files open at the lines that the reviewer read. */
  here: boolean
  url: string
  running: boolean
  reviewers: Array<{ key: string; cli: string; model?: string; verdict: string; tone: Tone; working: boolean; workingLabel: string; words: string; muted: boolean }>
  open: FindingData[]
  dismissed: Array<{ id: string; text: string }>
  hasOpen: boolean
  hasDismissed: boolean
  none: boolean
  /** Each press carries the findings that it acts on, as the viewer saw them, so a second press of it acts on nothing new. */
  /** `seen` is the latest time that any of the findings was sent, as the viewer saw them, or 0. */
  send: { text: string; disabled: boolean; picker: boolean; ids: string[]; seen: number }
  post: { text: string; show: boolean; ids: string[] }
  dismiss: { text: string; show: boolean; ids: string[] }
}

const EMPTY_DETAIL: DetailData = {
  key: '',
  notice: '',
  standing: '',
  here: false,
  url: '',
  running: false,
  reviewers: [],
  open: [],
  dismissed: [],
  hasOpen: false,
  hasDismissed: false,
  none: false,
  send: { text: 'Send', disabled: true, picker: false, ids: [], seen: 0 },
  post: { text: 'Post', show: false, ids: [] },
  dismiss: { text: 'Dismiss', show: false, ids: [] },
}

/** What the worker keeps about a viewer's open review. */
type Opened = {
  root: string
  id: string
  /** Whether the viewer's workspace is the review's own, or on the same folder. */
  here: boolean
  checked: Set<string>
  expanded: string | null
}

// ── Small helpers ───────────────────────────────────────────────────────────

/** A project's id in the panel's data: short, stable, and free of the folder's path. */
export const projectKey = (root: string): string => `p${createHash('sha256').update(root).digest('hex').slice(0, 10)}`

const rowKey = (project: string, id: string): string => `${project}-${id}`

/** A review's key among the worker's own records: its project's folder and its id. */
const reviewKey = (root: string, id: string): string => `${root}\n${id}`

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/**
 * Where a review stands: a short phrase for the badge in its row, its tone,
 * and, when the phrase leaves out what matters, a full sentence for the
 * drawer, or nothing.
 */
export function standing(row: Pick<ReviewRow, 'state' | 'reviewers'>): { text: string; tone: Tone; sentence: string } {
  const says = (text: string, tone: Tone, sentence = '') => ({ text, tone, sentence })
  if (row.state === 'running') return says('Reviewing', 'accent')
  if (row.state === 'stopped') return says('Stopped', 'neutral')
  const verdicts = row.reviewers.map((reviewer) => reviewer.verdict).filter(Boolean)
  if (verdicts.includes('request_changes')) return says('Changes requested', 'warning')
  if (verdicts.length > 0 && verdicts.length === row.reviewers.length) return says('Approved', 'success')
  if (verdicts.length > 0) return says('Partly approved', 'neutral', 'Some reviewers approved, and the rest did not finish.')
  if (row.reviewers.length > 0 && row.reviewers.every((reviewer) => reviewer.state === 'failed')) return says('Did not start', 'danger', 'No reviewer started.')
  return says('Unfinished', 'neutral')
}

/** The start of a finding's detail on one line, cut at a word. */
function previewOf(detail: string): string {
  const line = detail.replace(/\s+/gu, ' ').trim()
  if (line.length <= 120) return line
  const cut = line.slice(0, 119)
  const space = cut.lastIndexOf(' ')
  return `${(space > 60 ? cut.slice(0, space) : cut).trimEnd()}…`
}

const short = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

const agentOnly = (choice: AgentChoice): AgentChoice => ({ cli: choice.cli, ...(choice.model ? { model: choice.model } : {}) })

/** The agent that a reviewer that the owner adds starts on: another runtime than the ones chosen. */
function nextReviewer(chosen: ReadonlyArray<{ cli: string }>): AgentChoice {
  const used = new Set(chosen.map((each) => each.cli))
  return { cli: ['codex', 'claude-code'].find((cli) => !used.has(cli)) ?? 'claude-code' }
}

/** The reviewers as the start form draws them, each with its key, its name and whether it can be removed. */
function reviewerRows(choices: readonly AgentChoice[]) {
  return choices.map((choice, i) => ({
    key: String(i + 1),
    label: `Reviewer ${i + 1}`,
    removeLabel: `Remove reviewer ${i + 1}`,
    removable: i > 0,
    ...agentOnly(choice),
  }))
}

/**
 * The runtime and model of a choice in BuildDog's agent picker. A chat that
 * an extension starts takes no effort level, so an effort that the picker
 * wrote is left behind rather than refused.
 */
function picked(value: unknown, where: string): AgentChoice {
  const item = typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {}
  return read.agentChoice({ cli: item.cli, ...(item.model ? { model: item.model } : {}) }, where)
}

/** The agent choices that a press sent, as a list of 1 to `max`, or the reason it cannot be one. */
function choicesOf(value: unknown, max: number): AgentChoice[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new read.InputError(`Choose from 1 to ${max} reviewers.`)
  return value.map((each, i) => picked(each, `Reviewer ${i + 1}`))
}

// ── The layout ──────────────────────────────────────────────────────────────

const equals = (a: Parameters<typeof call<'equals'>>[1]['a'], b: Parameters<typeof call<'equals'>>[1]['b']) => call('equals', { a, b })
const present = (path: string) => call('required', { value: bind(path) })
const absent = (path: string) => call('not', { value: present(path) })
/** A row of the list is drawn when the viewer's filter shows every project, or its project. */
const inFilter = call('or', { values: [equals(bind('/view/project'), ALL), equals(bind('project'), bind('/view/project'))] })
/** A filter's own sentence is drawn when the viewer's filter is that one. */
const forFilter = (more: ReturnType<typeof call>) => call('and', { values: [equals(bind('key'), bind('/view/project')), more] })

/** Whether the viewer may change the panel. A device that may only look is shown no control that changes anything. */
const operates = bind('/view/canOperate')
const and = (...values: Array<ReturnType<typeof call> | ReturnType<typeof bind>>) => call('and', { values })

const startForm = Stack({
  gap: 'sm',
  visible: operates,
  children: [
    Row({
      gap: 'xs',
      align: 'center',
      wrap: true,
      children: [
        Row({
          gap: 'xs',
          align: 'center',
          wrap: true,
          children: each(
            '/view/reviewers',
            'key',
            Row({
              gap: 'none',
              align: 'center',
              children: [
                AgentPicker({ label: bind('label'), cli: bind('cli'), model: bind('model') }),
                IconButton({
                  icon: 'close',
                  label: bind('removeLabel'),
                  variant: 'ghost',
                  size: 'xs',
                  visible: bind('removable'),
                  onPress: action('reviewer.remove', { context: { key: bind('key'), reviewers: bind('/view/reviewers') } }),
                }),
              ],
            }),
          ),
        }),
        IconButton({
          icon: 'add',
          label: 'Add a reviewer',
          variant: 'ghost',
          size: 'sm',
          visible: bind('/view/canAdd'),
          onPress: action('reviewer.add', { context: { reviewers: bind('/view/reviewers') } }),
        }),
      ],
    }),
    Row({
      gap: 'xs',
      align: 'center',
      children: [
        Input({
          label: 'Pull request',
          labelHidden: true,
          placeholder: 'A pull request’s address, or nothing for this branch',
          value: bind('/view/draft'),
          maxLength: LIMITS.url,
          onSubmit: action('review.start', { context: { address: bind('/view/draft'), reviewers: bind('/view/reviewers'), once: bind('/view/once') } }),
        }),
        Button({
          text: 'Review this branch',
          variant: 'solid',
          tone: 'accent',
          visible: absent('/view/draft'),
          onPress: action('review.start', { context: { reviewers: bind('/view/reviewers'), once: bind('/view/once') } }),
        }),
        Button({
          text: 'Review the pull request',
          variant: 'solid',
          tone: 'accent',
          visible: present('/view/draft'),
          onPress: action('review.start', { context: { address: bind('/view/draft'), reviewers: bind('/view/reviewers'), once: bind('/view/once') } }),
        }),
      ],
    }),
  ],
})

const reviewList = Stack({
  gap: 'sm',
  children: [
    Select({ label: 'Project', labelHidden: true, value: bind('/view/project'), options: bind('/projects'), visible: bind('/several') }),
    Stack({ children: each('/filters', 'key', EmptyState({ icon: 'check', title: bind('empty'), visible: forFilter(equals(bind('count'), 0)) })) }),
    List({
      label: 'Reviews',
      children: each(
        '/reviews',
        'key',
        ListItem({
          title: bind('title'),
          visible: inFilter,
          current: equals(bind('key'), bind('/view/detail/key')),
          onPress: action('review.open', { context: { project: bind('project'), id: bind('id') } }),
          children: [
            Row({
              gap: 'xs',
              align: 'center',
              wrap: true,
              children: [
                Row({ gap: 'xs', align: 'center', children: each('agents', 'key', AgentIcon({ cli: bind('cli'), model: bind('model') })) }),
                Badge({ text: bind('standing'), tone: bind('tone') }),
                Row({ gap: 'xs', align: 'center', children: each('counts', 'key', Badge({ text: bind('text'), tone: bind('tone') })) }),
                RelativeTime({ at: bind('createdAt'), format: 'short', muted: true }),
                Text({ text: bind('projectName'), muted: true, visible: equals(bind('/view/project'), ALL) }),
              ],
            }),
          ],
        }),
      ),
    }),
    Stack({ children: each('/filters', 'key', Text({ text: bind('more'), muted: true, visible: forFilter(present('more')) })) }),
  ],
})

// formatString's own syntax names the item's paths: this is not a template literal.
// biome-ignore lint/suspicious/noTemplateCurlyInString: formatString reads `${path}` itself.
const where = call('formatString', { value: '${file}:${lines}' })

const openFinding = Stack({
  gap: 'xs',
  children: [
    Separator({ visible: call('not', { value: bind('first') }) }),
    Checkbox({ label: bind('title'), checked: bind('checked'), visible: operates, onChange: action('finding.choose', { context: { id: bind('id') } }) }),
    Text({ text: bind('title'), visible: call('not', { value: operates }) }),
    Row({
      gap: 'sm',
      align: 'center',
      wrap: true,
      children: [
        Badge({ text: bind('severity'), tone: bind('tone') }),
        Link({ text: where, visible: bind('/view/detail/here'), onPress: call('openFile', { path: bind('file'), line: bind('line') }) }),
        Text({ text: where, muted: true, visible: call('not', { value: bind('/view/detail/here') }) }),
        // The reviewer is named by its place among the review's reviewers, so that no finding repeats its agent.
        ...Array.from({ length: LIMITS.reviewers }, (_, i) =>
          AgentIcon({ cli: bind(`/view/detail/reviewers/${i}/cli`), model: bind(`/view/detail/reviewers/${i}/model`), visible: equals(bind('reviewer'), i) }),
        ),
        Badge({ text: 'Sent', tone: 'accent', visible: bind('sent') }),
        // Where GitHub said where the finding went, Posted links to it there.
        Link({ text: 'Posted', href: bind('postedUrl'), visible: present('postedUrl') }),
        Badge({ text: 'Posted', tone: 'accent', visible: and(bind('posted'), absent('postedUrl')) }),
        IconButton({
          icon: 'close',
          label: 'Dismiss this finding',
          tooltip: 'Dismiss',
          variant: 'ghost',
          size: 'xs',
          visible: operates,
          onPress: action('finding.dismiss', { context: { id: bind('id') } }),
        }),
      ],
    }),
    Collapsible({
      title: bind('preview'),
      open: bind('expanded'),
      onChange: action('finding.expand', { context: { id: bind('id') } }),
      children: [
        Stack({
          gap: 'sm',
          children: [
            Markdown({ content: bind('detail') }),
            Text({ text: bind('failure'), tone: 'warning', visible: present('failure') }),
            Markdown({ content: bind('suggestion'), visible: present('suggestion') }),
          ],
        }),
      ],
    }),
  ],
})

const reviewDrawer = Drawer({
  title: bind('/view/title'),
  open: bind('/view/drawer'),
  onClose: action('review.close'),
  children: [
    Stack({
      gap: 'md',
      children: [
        Stack({
          gap: 'xs',
          children: [
            Link({ text: bind('/view/detail/url'), href: bind('/view/detail/url'), visible: present('/view/detail/url') }),
            Stack({
              gap: 'xs',
              children: each(
                '/view/detail/reviewers',
                'key',
                Row({
                  gap: 'sm',
                  align: 'center',
                  children: [
                    AgentIcon({ cli: bind('cli'), model: bind('model'), visible: present('cli') }),
                    Badge({ text: bind('verdict'), tone: bind('tone'), visible: call('not', { value: bind('working') }) }),
                    Spinner({ label: bind('workingLabel'), visible: bind('working') }),
                    Text({ text: bind('words'), muted: bind('muted'), visible: present('words') }),
                  ],
                }),
              ),
            }),
            Text({ text: bind('/view/detail/standing'), visible: present('/view/detail/standing') }),
            Row({
              visible: and(bind('/view/detail/running'), operates),
              children: [Button({ text: 'Stop the review', size: 'sm', variant: 'outline', tone: 'danger', onPress: action('review.stop') })],
            }),
          ],
        }),
        Row({
          gap: 'xs',
          align: 'center',
          wrap: true,
          visible: and(bind('/view/detail/hasOpen'), operates),
          children: [
            AgentPicker({
              label: 'Agent for the new chat',
              cli: bind('/view/sendAgent/cli'),
              model: bind('/view/sendAgent/model'),
              visible: bind('/view/detail/send/picker'),
            }),
            Button({
              text: bind('/view/detail/send/text'),
              size: 'sm',
              disabled: bind('/view/detail/send/disabled'),
              onPress: action('findings.send', { context: { agent: bind('/view/sendAgent'), ids: bind('/view/detail/send/ids'), seen: bind('/view/detail/send/seen') } }),
            }),
            Button({
              text: bind('/view/detail/post/text'),
              size: 'sm',
              icon: 'pull-request',
              visible: bind('/view/detail/post/show'),
              onPress: action('findings.post', { context: { ids: bind('/view/detail/post/ids') } }),
            }),
            Button({
              text: bind('/view/detail/dismiss/text'),
              size: 'sm',
              variant: 'ghost',
              visible: bind('/view/detail/dismiss/show'),
              onPress: action('findings.dismiss', { context: { ids: bind('/view/detail/dismiss/ids') } }),
            }),
          ],
        }),
        Text({ text: bind('/view/detail/notice'), tone: 'warning', visible: present('/view/detail/notice') }),
        Text({ text: 'No open findings.', muted: true, visible: bind('/view/detail/none') }),
        Stack({ gap: 'md', children: each('/view/detail/open', 'id', openFinding) }),
        Stack({
          gap: 'xs',
          visible: bind('/view/detail/hasDismissed'),
          children: [
            Separator({}),
            Stack({
              gap: 'xs',
              children: each(
                '/view/detail/dismissed',
                'id',
                Row({
                  gap: 'sm',
                  align: 'center',
                  children: [
                    Text({ text: bind('text'), muted: true, truncate: true }),
                    IconButton({
                      icon: 'refresh',
                      label: 'Restore this finding',
                      tooltip: 'Restore',
                      variant: 'ghost',
                      size: 'xs',
                      visible: operates,
                      onPress: action('finding.restore', { context: { id: bind('id') } }),
                    }),
                  ],
                }),
              ),
            }),
          ],
        }),
      ],
    }),
  ],
})

const layout = Stack({ gap: 'md', children: [startForm, reviewList, reviewDrawer] })

// ── The panel ───────────────────────────────────────────────────────────────

type PanelDeps = {
  storage: ModuleStorageService
  reviews: Reviews
  projects: Projects
  poster: Poster
  gitInfo(workspaceId: string): Promise<ModuleWorkspaceGitInfoResult>
  defaultBase(folder: string): Promise<string | null>
  log(message: string): void
}

/**
 * How many components the panel may draw. BuildDog's reader draws at most
 * 5,000 for one surface, and it counts the rows that the filter hides too.
 * So the list holds only as many rows as fit beside the rest of the panel:
 * the start form and the drawer at the caps (`fixed`), two lines for each
 * project's filter, and at most `perRow` components for each row (the row,
 * its three agents, its standing, its four counts, its time and its project).
 * The drawer at the caps draws about 660: twenty for each of its 30
 * findings, and the rest around them. `fixed` leaves room beside that.
 */
export const DRAWN = { components: 5000, fixed: 760, perProject: 2, perRow: 14 } as const
/** A project's newest reviews that the list keeps however many other projects have newer ones. */
const FLOOR = 5
/** The most that the list may measure, under the shared model's 448 KiB, with room for the rest of the model. */
const LIST_BUDGET = 400 * 1024
/** What a project's option and filter measure, beside its name: their keys, values and sentences at their longest. */
const PROJECT_BYTES = 300

/**
 * The most that the open review may measure. A viewer's own data holds at
 * most 32 KiB, and the rest of it (the start form's reviewers, the title and
 * the like) measures under 2 KiB at the caps.
 */
export const DETAIL_BUDGET = SURFACE_PANEL_LIMITS.maxViewSize - 2 * 1024
/** What an expanded finding says when the review holds too much for its text. */
const SHED = 'This review holds too much to show this finding’s text here. Send it to a chat to read it there.'

/**
 * The open review as it fits in `budget`. When it would not fit, it lets go
 * of what can be read elsewhere: first the text of the finding that is
 * expanded, then the one-line previews, then the links to where findings
 * were posted, and then the dismissed findings' titles. The files and titles of the open findings, which LIMITS keeps
 * short, always stay.
 */
export function fitDetail(detail: DetailData, budget = DETAIL_BUDGET): DetailData {
  if (measure(detail) <= budget) return detail
  let next: DetailData = {
    ...detail,
    open: detail.open.map((finding) => (finding.expanded ? { ...finding, detail: SHED, failure: '', suggestion: '' } : finding)),
  }
  if (measure(next) <= budget) return next
  next = { ...next, open: next.open.map((finding) => ({ ...finding, preview: '' })) }
  if (measure(next) <= budget) return next
  // A posted finding still says that it was posted, without the link.
  next = { ...next, open: next.open.map((finding) => ({ ...finding, postedUrl: '' })) }
  if (measure(next) <= budget) return next
  return { ...next, dismissed: next.dismissed.map((finding) => ({ ...finding, text: short(finding.text, 40) })) }
}

/** What a value measures as BuildDog measures a panel's data: string lengths, keys, and a fixed cost for each value. */
export function measure(value: unknown): number {
  if (typeof value === 'string') return 8 + value.length
  if (value === null || typeof value !== 'object') return 8
  if (Array.isArray(value)) return value.reduce((sum: number, each) => sum + measure(each), 8)
  return Object.entries(value).reduce((sum, [key, each]) => (each === undefined ? sum : sum + key.length + measure(each)), 8)
}

export function createPanel(deps: PanelDeps) {
  const { reviews, projects } = deps

  /** Every project's reviews, newest first, as its index last said. */
  const rows = new Map<string, ReviewRow[]>()
  /** The project of each workspace that has opened the panel. */
  const hereOf = new Map<string, string>()
  /** The folder of each workspace that has opened the panel. */
  const folderOf = new Map<string, string>()
  const roots = new Map<string, string>()
  /** The workspaces whose shared model is loaded, which every change is written to. */
  const loaded = new Set<string | null>()
  /** The review that each viewer has open. */
  const opened = new Map<string, Opened>()
  let reviewerChoice: AgentChoice[] = [{ ...DEFAULT_REVIEWER }]
  let sendAgent: AgentChoice = { cli: 'claude-code' }

  const remember = (root: string): string => {
    const key = projectKey(root)
    roots.set(key, root)
    return key
  }

  const readRows = async (root: string): Promise<void> => {
    remember(root)
    rows.set(root, await reviews.list(root))
  }

  const readChoice = async (key: string): Promise<unknown> => {
    const stored = await deps.storage.get({ key })
    return stored.ok && stored.found ? stored.value : undefined
  }

  // Everything that the panel needs before its first viewer: each project's list, and the owner's choices.
  let started: Promise<void> | null = null
  const start = (): Promise<void> => {
    started ??= (async () => {
      for (const root of await projects.all()) {
        try {
          await readRows(root)
        } catch (error) {
          deps.log(`Reviews could not read the reviews of a project for its panel: ${read.messageOf(error)}`)
        }
      }
      const chosen = await readChoice(REVIEWERS_KEY)
      if (Array.isArray(chosen)) {
        try {
          reviewerChoice = choicesOf(chosen.slice(0, LIMITS.reviewers), LIMITS.reviewers)
        } catch {
          // A choice that no longer reads is left at the default.
        }
      }
      const agent = await readChoice(SEND_AGENT_KEY)
      try {
        if (agent !== undefined) sendAgent = picked(agent, 'The agent')
      } catch {
        // As above.
      }
    })().catch((error: unknown) => {
      started = null
      throw error
    })
    return started
  }

  /** Each project's name: its folder's name, with its parent's where two projects share one. */
  const projectNames = (): Map<string, string> => {
    const all = [...rows.keys()]
    const names = new Map<string, string>()
    for (const root of all) {
      const name = basename(root) || root
      const twin = all.some((other) => other !== root && basename(other) === name)
      names.set(root, twin ? `${name} in ${basename(dirname(root)) || dirname(root)}` : name)
    }
    return names
  }

  function rowData(project: string, projectName: string, row: ReviewRow): RowData {
    const where = standing(row)
    return {
      key: rowKey(project, row.id),
      project,
      projectName,
      id: row.id,
      title: subjectName(row.subject),
      standing: where.text,
      tone: where.tone,
      agents: row.reviewers.filter((each) => each.cli).map((each, i) => ({ key: String(i), cli: each.cli, ...(each.model ? { model: each.model } : {}) })),
      counts: SEVERITIES.filter((severity) => row.counts[severity] > 0).map((severity) => ({
        key: severity,
        text: `${row.counts[severity]} ${severity}`,
        tone: SEVERITY_TONE[severity],
      })),
      createdAt: row.createdAt,
    }
  }

  /**
   * The projects that a workspace's filter lists: the workspace's own, then
   * each project that has reviews, the one with the newest review first. A
   * project costs its two lines in the panel and its newest few rows, which
   * the list always keeps, and the filter lists as many as the panel can
   * draw and the model can hold, as the list itself is budgeted. Every
   * project with a running review is listed, since its review always shows.
   */
  function listedProjects(workspaceId: string | null, names: Map<string, string>) {
    const own = workspaceId === null ? undefined : roots.get(hereOf.get(workspaceId) ?? '')
    const candidates = [...rows.entries()]
      .filter(([root, list]) => list.length > 0 || root === own)
      .map(([root, list]) => ({ root, key: projectKey(root), name: names.get(root) ?? root, list }))
      .sort((a, b) => Number(b.root === own) - Number(a.root === own) || (b.list[0]?.createdAt ?? 0) - (a.list[0]?.createdAt ?? 0))
    let drawn = DRAWN.fixed + DRAWN.perProject
    let size = 0
    const listed: typeof candidates = []
    for (const each of candidates) {
      const floor = each.list.slice(0, FLOOR)
      const cost = DRAWN.perProject + DRAWN.perRow * floor.length
      const bytes = PROJECT_BYTES + each.name.length + floor.reduce((sum, row) => sum + measure(rowData(each.key, each.name, row)), 0)
      const running = each.list.some((row) => row.state === 'running')
      if (!running && each.root !== own && (drawn + cost > DRAWN.components || size + bytes > LIST_BUDGET)) continue
      listed.push(each)
      drawn += cost
      size += bytes
    }
    return { listed: listed.sort((a, b) => a.name.localeCompare(b.name)), unlisted: candidates.length - listed.length }
  }

  /**
   * A workspace's shared model: the reviews of the projects that its filter
   * lists, newest first. The list holds as many as the panel can draw
   * (DRAWN): each project's newest few, then the newest of the rest, and
   * every review that is running. It says how many older reviews it leaves
   * out, for every project and for each one.
   */
  function sharedModel(workspaceId: string | null): SharedModel {
    const names = projectNames()
    const { listed } = listedProjects(workspaceId, names)
    const unlisted = [...rows.values()].reduce((sum, list) => sum + list.length, 0) - listed.reduce((sum, each) => sum + each.list.length, 0)
    const all = listed.flatMap(({ key, name, list }) => list.map((row, i) => ({ row, rank: i, data: rowData(key, name, row) })))
    all.sort((a, b) => b.row.createdAt - a.row.createdAt)
    const room = Math.max(0, Math.floor((DRAWN.components - DRAWN.fixed - DRAWN.perProject * (listed.length + 1)) / DRAWN.perRow))
    const kept = new Set(all.filter((each) => each.row.state === 'running' || each.rank < FLOOR).slice(0, room))
    for (const each of all) if (kept.size < room) kept.add(each)
    for (const each of all) if (each.row.state === 'running') kept.add(each)
    // A list of the longest rows could still pass the model's size before it reaches the room above.
    let size = listed.reduce((sum, each) => sum + PROJECT_BYTES + each.name.length, 0) + all.reduce((sum, each) => sum + (kept.has(each) ? measure(each.data) : 0), 0)
    for (const each of [...all].reverse()) {
      if (size <= LIST_BUDGET) break
      if (!kept.has(each) || each.row.state === 'running') continue
      kept.delete(each)
      size -= measure(each.data)
    }
    const shown = all.filter((each) => kept.has(each)).map((each) => each.data)
    const left = (project: string | null) => all.filter((each) => !kept.has(each) && (project === null || each.data.project === project)).length
    const more = (count: number) => (count === 0 ? '' : `${plural(count, 'older review')} ${count === 1 ? 'is' : 'are'} not shown, to keep the panel small.`)
    return {
      several: listed.length > 1,
      projects: [{ value: ALL, label: 'Every project' }, ...listed.map(({ key, name }) => ({ value: key, label: name }))],
      filters: [
        { key: ALL, count: all.length + unlisted, empty: 'No reviews yet.', more: more(left(null) + unlisted) },
        ...listed.map(({ key, list }) => ({ key, count: list.length, empty: 'No reviews in this project yet.', more: more(left(key)) })),
      ],
      reviews: shown,
    }
  }

  // ── The open review, in a viewer's own data ──────────────────────────────

  function detailOf(review: Review, state: Opened, project: string): DetailData {
    const findings = ordered(review.findings)
    const open = findings.filter((finding) => finding.state === 'open')
    const dismissed = findings.filter((finding) => finding.state === 'dismissed')
    const byAgent = new Map(review.reviewers.map((reviewer, i) => [reviewer.agentId, i] as const).filter(([agentId]) => agentId))
    const chosen = open.filter((finding) => state.checked.has(finding.id))
    const toSend = chosen.length > 0 ? chosen : open.filter((finding) => !finding.sentAt)
    const isPullRequest = review.subject.kind === 'pull_request'
    const toPost = isPullRequest ? (chosen.length > 0 ? chosen : open.filter((finding) => !finding.posted)) : []
    const toRequester = review.requester?.ownChat === true
    const what = (list: readonly Finding[]) => (chosen.length > 0 ? `${list.length}` : `all ${list.length}`)
    const data = (finding: Finding, i: number): FindingData => {
      const expanded = finding.id === state.expanded
      return {
        id: finding.id,
        first: i === 0,
        severity: finding.severity,
        tone: SEVERITY_TONE[finding.severity],
        file: finding.file,
        line: finding.line,
        lines: finding.endLine ? `${finding.line}-${finding.endLine}` : String(finding.line),
        title: finding.title,
        reviewer: byAgent.get(finding.by) ?? -1,
        sent: finding.sentAt !== undefined,
        posted: finding.posted !== undefined,
        postedUrl: finding.posted?.url ?? '',
        checked: state.checked.has(finding.id),
        expanded,
        preview: previewOf(finding.detail),
        detail: expanded ? finding.detail : '',
        failure: expanded ? (finding.failure ?? '') : '',
        suggestion: expanded ? (finding.suggestion ?? '') : '',
      }
    }
    return {
      key: rowKey(project, review.id),
      notice: notices.get(reviewKey(state.root, state.id)) ?? '',
      standing: standing(review).sentence,
      here: state.here,
      url: review.subject.kind === 'pull_request' ? review.subject.url : '',
      running: review.state === 'running',
      reviewers: review.reviewers.map((reviewer, i) => {
        const working = isRunning(reviewer.state)
        const [verdict, tone]: [string, Tone] =
          reviewer.verdict === 'approve'
            ? ['Approves', 'success']
            : reviewer.verdict === 'request_changes'
              ? ['Requests changes', 'warning']
              : reviewer.state === 'failed'
                ? ['Did not start', 'danger']
                : ['Unfinished', 'neutral']
        return {
          key: String(i),
          cli: reviewer.cli,
          ...(reviewer.model ? { model: reviewer.model } : {}),
          verdict,
          tone,
          working,
          workingLabel: reviewer.state === 'starting' ? 'Starting' : 'Reviewing',
          words: short(reviewer.summary ?? reviewer.error ?? '', LIMITS.summary),
          muted: reviewer.state !== 'finished',
        }
      }),
      open: open.map(data),
      dismissed: dismissed.map((finding) => ({ id: finding.id, text: `${finding.file}:${finding.line} ${finding.title}` })),
      hasOpen: open.length > 0,
      hasDismissed: dismissed.length > 0,
      none: open.length === 0 && review.state !== 'running',
      send: {
        text: toSend.length === 0 ? 'Every open finding was sent' : toRequester ? `Send ${what(toSend)} to the chat that asked` : `Send ${what(toSend)} to a new chat`,
        disabled: toSend.length === 0,
        picker: !toRequester,
        ids: toSend.map((finding) => finding.id),
        seen: Math.max(0, ...toSend.map((finding) => finding.sentAt ?? 0)),
      },
      post: { text: `Post ${what(toPost)} to the pull request`, show: toPost.length > 0, ids: toPost.map((finding) => finding.id) },
      dismiss: { text: `Dismiss ${chosen.length}`, show: chosen.length > 0, ids: chosen.map((finding) => finding.id) },
    }
  }

  /** Writes the review that a viewer has open into its view, or closes the drawer when the review is gone. */
  async function showDetail(viewerId: string, view: SurfaceViewWriter): Promise<void> {
    const state = opened.get(viewerId)
    if (!state) return
    let review: Review
    try {
      review = await reviews.get(state.root, state.id)
    } catch (error) {
      if (error instanceof read.OpError && error.code === 'not_found') {
        opened.delete(viewerId)
        view.write('/view/drawer', false)
        view.write('/view/detail', EMPTY_DETAIL)
        return
      }
      throw error
    }
    // A choice of a finding that is gone, or that the owner dismissed, is dropped.
    const open = new Set(review.findings.filter((finding) => finding.state === 'open').map((finding) => finding.id))
    for (const id of state.checked) if (!open.has(id)) state.checked.delete(id)
    if (state.expanded && !open.has(state.expanded)) state.expanded = null
    view.write('/view/title', subjectName(review.subject))
    view.write('/view/detail', fitDetail(detailOf(review, state, projectKey(state.root))))
  }

  // ── Keeping every viewer up to date ──────────────────────────────────────

  // Every read of the reviews that ends in a write to the panel goes through
  // one queue, the presses' as well as the changes', so that a read that
  // started earlier never writes over what a later one wrote.
  let queue: Promise<void> = Promise.resolve()
  // BuildDog ends a call when it answers, and refuses anything that work set
  // going by that call asks of it afterwards. A change that an agent's tool
  // call or a panel's load sets going is read after that call has answered,
  // so the queue runs as the extension's own work instead. The panel is made
  // in `activate`, and a background extension's own work may call BuildDog at
  // any time.
  const ownWork = new AsyncResource('reviews-panel')

  /** Runs `work` on the queue, as the extension's own work, and answers what it answers. */
  function serial<T>(work: () => Promise<T>): Promise<T> {
    return ownWork.runInAsyncScope(() => {
      const done = queue.then(work)
      queue = done.then(
        () => undefined,
        () => undefined,
      )
      return done
    })
  }

  /** A project's reviews changed: its list is read again, and every viewer's list and open review follow. */
  async function refresh(root: string): Promise<void> {
    if (started === null) return
    await started.catch(() => undefined)
    await readRows(root)
    await broadcast()
    const viewers = new Set(panel.viewers().map((viewer) => viewer.id))
    for (const [viewerId, state] of opened) {
      if (!viewers.has(viewerId)) {
        opened.delete(viewerId)
        continue
      }
      if (state.root !== root) continue
      try {
        await showDetail(viewerId, panel.view(viewerId))
      } catch (error) {
        deps.log(`Reviews could not show a review that changed: ${read.messageOf(error)}`)
      }
    }
  }

  /** Writes each workspace's list to its model, for every workspace that has the panel open, and lets go of the ones that nobody views. */
  async function broadcast(): Promise<void> {
    for (const workspaceId of [...loaded]) {
      if (panel.viewers(workspaceId).length === 0 && panel.forget(workspaceId)) {
        loaded.delete(workspaceId)
        continue
      }
      const shared = panel.model(workspaceId)
      await shared.ready()
      shared.replace(sharedModel(workspaceId))
    }
  }

  /** Called by the reviews whenever a project's reviews change. */
  function changed(root: string): void {
    serial(() => refresh(root)).catch((error: unknown) => deps.log(`Reviews could not update its panel: ${read.messageOf(error)}`))
  }

  /** Writes a viewer's open review again, in its turn on the queue. */
  const redraw = (viewerId: string, view: SurfaceViewWriter): Promise<void> => serial(() => showDetail(viewerId, view))

  // ── What the presses do ──────────────────────────────────────────────────

  type Event = SurfaceActionEvent<SharedModel>
  type Handler = (event: Event) => Promise<void> | void

  /** A handler whose refusals of input and of the operation become the viewer's sentence, and which waits for the panel to catch up. */
  const handler =
    (work: Handler): Handler =>
    async (event) => {
      try {
        await work(event)
        await queue
      } catch (error) {
        if (error instanceof read.InputError || error instanceof read.OpError) {
          event.edit.refuse(error.message)
          return
        }
        throw error
      }
    }

  /** The review that the viewer has open. A press on it lets go of what the last send or post left to say, for every viewer. */
  const openedBy = (event: Event): Opened => {
    const state = opened.get(event.viewer.id)
    if (!state) throw new read.OpError('not_found', 'Open a review first.')
    if (notices.delete(reviewKey(state.root, state.id))) changed(state.root)
    return state
  }

  /** Work that a press leaves running after it is answered. */
  const working = new Set<Promise<void>>()

  /**
   * Runs the slow part of a press after the press is answered, as the
   * worker's own work: a handler has 30 seconds, and posting to a large pull
   * request, or a new chat that is slow to start, can take longer. What it
   * changes reaches every viewer as any change does. When it fails, the
   * failure is logged, and the review says why to every viewer that opens it,
   * until a later press on the review replaces or clears it.
   */
  const later = (state: Opened, work: () => Promise<void>): void => {
    const run = ownWork.runInAsyncScope(async () => {
      try {
        await work()
      } catch (error) {
        const known = error instanceof read.OpError || error instanceof read.InputError
        deps.log(`Reviews could not finish a press on review ${state.id}: ${read.messageOf(error)}`)
        notices.set(reviewKey(state.root, state.id), known ? error.message : `That did not work: ${read.messageOf(error)}`)
        changed(state.root)
      }
    })
    working.add(run)
    void run.finally(() => working.delete(run))
  }

  const findingId = (event: Event): string => read.findingId(event.context.id, 'id')

  /**
   * Refuses a press that would start or drive a chat when the viewer may not.
   * BuildDog checks the call itself against the viewer who pressed, because
   * the panel makes it inside the press. This only says so in a plain sentence
   * before anything is recorded.
   */
  const mayChat = (event: Event, need: 'conversation:create' | 'conversation:operate', what: string): void => {
    const { invoker } = event.viewer
    if (invoker.clientId === 'owner' || (invoker.grants as readonly string[]).includes(need)) return
    const who = invoker.deviceName ?? 'This device'
    const may = need === 'conversation:create' ? 'may not start chats' : 'may not send to chats'
    throw new read.OpError('not_allowed', `${who} ${may}, so it cannot ${what}.`)
  }

  /**
   * The findings that a press acts on, as it carries them: the ones that the
   * viewer saw it act on when it pressed. Each must still be open, and none
   * may be one that `done` refuses (being sent now, or posted already), so a
   * second press of the same button is refused rather than acting on findings
   * that nobody chose.
   */
  const carried = (review: Review, event: Event, done: (finding: Finding) => boolean, already: string): string[] => {
    const ids = read.findingIds(event.context.ids, 'ids', LIMITS.findings)
    for (const id of ids) {
      const finding = review.findings.find((each) => each.id === id)
      if (finding?.state !== 'open') throw new read.OpError('conflict', 'Those findings changed. Look at them again, and press once more.')
      if (done(finding)) throw new read.OpError('conflict', already)
    }
    return ids
  }

  /** The findings that are being sent now, by review, so that a press while one is sending cannot send them again. */
  const sending = new Map<string, Set<string>>()
  /** Why a review's last send or post failed after its press was answered, by review. */
  const notices = new Map<string, string>()
  /** The starts that were used, so that a second press of the same start starts nothing. The oldest go first. */
  const usedStarts = new Set<string>()
  const USED_STARTS = 1000

  /**
   * Whether a review's files open in a workspace: only in the review's own
   * workspace, or in one on the same folder. A git worktree is the same
   * project as its main checkout, but another checkout, often on another
   * branch, so a file there is not the file that the reviewer read.
   */
  const inReviewFolder = async (workspaceId: string | null, review: Review): Promise<boolean> => {
    if (workspaceId === null) return false
    if (workspaceId === review.workspaceId) return true
    const folder = folderOf.get(workspaceId)
    if (folder === undefined) return false
    if (review.subject.kind === 'branch') return review.subject.folder === folder
    try {
      return (await projects.of(review.workspaceId)).folder === folder
    } catch {
      return false
    }
  }

  const openReview = async (event: Event, root: string, id: string): Promise<void> => {
    const review = await reviews.get(root, id)
    const first = ordered(review.findings).find((finding) => finding.state === 'open')
    opened.set(event.viewer.id, { root, id, here: await inReviewFolder(event.workspaceId, review), checked: new Set(), expanded: first?.id ?? null })
    await redraw(event.viewer.id, event.view)
    event.view.write('/view/drawer', true)
  }

  /** Starts the review that a press asks for, and answers where it is recorded. */
  const startReview = async (event: Event): Promise<{ root: string; id: string }> => {
    const chosen = choicesOf(event.context.reviewers, LIMITS.reviewers)
    const address = typeof event.context.address === 'string' ? event.context.address.trim() : ''
    if (!event.workspaceId) throw new read.OpError('not_allowed', 'Open this panel in a project to review its branch.')
    const { root, folder } = await projects.of(event.workspaceId)
    let subject: Subject
    if (address) {
      subject = { kind: 'pull_request', ...read.pullRequest(address, 'The address') }
    } else {
      const git = await deps.gitInfo(event.workspaceId)
      if (!git.ok) throw new read.OpError('not_allowed', `This workspace's folder is not a git repository that Reviews can read: ${git.message}`)
      if (!git.branch) throw new read.OpError('not_allowed', 'This workspace is not on a branch. Paste a pull request’s address instead.')
      subject = { kind: 'branch', folder, branch: read.branchToReview(git.branch), base: await deps.defaultBase(folder) }
    }
    // The choice is kept where a review that an agent asks for reads it too.
    reviewerChoice = chosen
    const saved = await deps.storage.set({ key: REVIEWERS_KEY, value: chosen })
    if (!saved.ok) deps.log(`Reviews could not keep the reviewers that the owner chose: ${saved.message}`)
    // The review is recorded, and its reviewers' chats are created in this press, so that BuildDog
    // checks them against the viewer who pressed. The press waits for them only up to a bound.
    const review = await reviews.begin(root, { workspaceId: event.workspaceId, subject, reviewers: chosen })
    return { root, id: review.id }
  }

  const actions: Record<string, Handler> = {
    'review.open': handler(async (event) => {
      const root = roots.get(String(event.context.project ?? ''))
      if (!root) throw new read.OpError('not_found', 'That project’s reviews are no longer here.')
      await openReview(event, root, read.reviewId(event.context))
    }),

    'review.close': (event) => {
      opened.delete(event.viewer.id)
      event.view.write('/view/detail', EMPTY_DETAIL)
    },

    'reviewer.add': handler((event) => {
      const chosen = choicesOf(event.context.reviewers, LIMITS.reviewers)
      if (chosen.length >= LIMITS.reviewers) throw new read.InputError(`A review has at most ${LIMITS.reviewers} reviewers.`)
      const next = [...chosen, nextReviewer(chosen)]
      event.view.write('/view/reviewers', reviewerRows(next))
      event.view.write('/view/canAdd', next.length < LIMITS.reviewers)
    }),

    'reviewer.remove': handler((event) => {
      const chosen = choicesOf(event.context.reviewers, LIMITS.reviewers)
      const at = Number(event.context.key) - 1
      const next = at > 0 ? chosen.filter((_, i) => i !== at) : chosen
      event.view.write('/view/reviewers', reviewerRows(next))
      event.view.write('/view/canAdd', next.length < LIMITS.reviewers)
    }),

    'review.start': handler(async (event) => {
      // Each start that the panel offers can be used once. The view holds the next one.
      const once = event.context.once
      if (typeof once !== 'string' || once.length === 0 || once.length > LIMITS.id) throw new read.InputError('This press could not be read. Press again.')
      if (usedStarts.has(once)) throw new read.OpError('conflict', 'That review was started already.')
      mayChat(event, 'conversation:create', 'start a review')
      usedStarts.add(once)
      let started: { root: string; id: string }
      try {
        started = await startReview(event)
      } catch (error) {
        // A start that was refused can be pressed again.
        usedStarts.delete(once)
        throw error
      }
      // The review is recorded, so this start stays used, whatever happens next.
      if (usedStarts.size > USED_STARTS) usedStarts.delete(usedStarts.values().next().value as string)
      event.view.write('/view/once', randomUUID())
      // The box is emptied rather than removed: see `view` below.
      event.view.write('/view/draft', '')
      await queue
      await openReview(event, started.root, started.id)
    }),

    'review.stop': handler(async (event) => {
      const state = openedBy(event)
      await reviews.stop(state.root, state.id)
    }),


    'finding.choose': handler(async (event) => {
      const state = openedBy(event)
      const id = findingId(event)
      if (event.context.$event === true) state.checked.add(id)
      else state.checked.delete(id)
      await redraw(event.viewer.id, event.view)
    }),

    'finding.expand': handler(async (event) => {
      const state = openedBy(event)
      const id = findingId(event)
      state.expanded = event.context.$event === true ? id : state.expanded === id ? null : state.expanded
      await redraw(event.viewer.id, event.view)
    }),

    'finding.dismiss': handler(async (event) => {
      const state = openedBy(event)
      const id = findingId(event)
      state.checked.delete(id)
      await reviews.dismiss(state.root, state.id, [id], true)
    }),

    'finding.restore': handler(async (event) => {
      const state = openedBy(event)
      await reviews.dismiss(state.root, state.id, [findingId(event)], false)
    }),

    'findings.dismiss': handler(async (event) => {
      const state = openedBy(event)
      const ids = carried(await reviews.get(state.root, state.id), event, () => false, '')
      for (const id of ids) state.checked.delete(id)
      await reviews.dismiss(state.root, state.id, ids, true)
    }),

    'findings.send': handler(async (event) => {
      const state = openedBy(event)
      const key = reviewKey(state.root, state.id)
      const review = await reviews.get(state.root, state.id)
      let agent: AgentChoice | undefined
      if (review.requester?.ownChat === true) mayChat(event, 'conversation:operate', 'send the findings to the chat that asked')
      else {
        mayChat(event, 'conversation:create', 'send the findings to a new chat')
        agent = picked(event.context.agent, 'The agent')
      }
      // The findings that are being sent are read after the last wait, then checked and marked with
      // nothing awaited between, so that of two presses at once only the first passes.
      const busy = sending.get(key) ?? new Set<string>()
      // A finding that the viewer saw as sent may go again when the viewer ticks it. One that is being
      // sent now is refused, and so is one sent after the viewer saw it, which is what a second press of
      // the same button finds: BuildDog runs a viewer's presses one at a time, so the first has finished.
      const seen = event.context.seen
      if (typeof seen !== 'number' || !Number.isFinite(seen)) throw new read.InputError('This press could not be read. Press again.')
      const ids = carried(review, event, (finding) => busy.has(finding.id), 'Those findings are being sent now.')
      carried(review, event, (finding) => (finding.sentAt ?? 0) > seen, 'Those findings were sent already.')
      for (const id of ids) busy.add(id)
      sending.set(key, busy)
      const done = () => {
        for (const id of ids) busy.delete(id)
        // Another press may have put a set of its own in the meantime, which is left alone.
        if (busy.size === 0 && sending.get(key) === busy) sending.delete(key)
      }
      let finishing: Promise<void>
      try {
        if (agent) {
          sendAgent = agent
          const saved = await deps.storage.set({ key: SEND_AGENT_KEY, value: agent })
          if (!saved.ok) deps.log(`Reviews could not keep the agent that the owner chose: ${saved.message}`)
        }
        // The send, or the new chat, is called in this press, so that BuildDog checks it against the
        // viewer who pressed. Only a new chat that is slow to start is waited for after the press.
        finishing = (await reviews.send(state.root, state.id, ids, agent)).finishing
      } catch (error) {
        done()
        throw error
      }
      // The guard is let go once the send has finished, which is scheduled before the redraw, which can throw.
      later(state, async () => {
        try {
          await finishing
        } finally {
          done()
        }
      })
      for (const id of ids) state.checked.delete(id)
      await redraw(event.viewer.id, event.view)
    }),

    'findings.post': handler(async (event) => {
      const state = openedBy(event)
      const ids = carried(await reviews.get(state.root, state.id), event, (finding) => finding.posted !== undefined, 'Those findings are posted already.')
      // The post is recorded before the press is answered, and goes to GitHub afterwards.
      const token = await deps.poster.begin(state.root, state.id, ids)
      // From here the review is locked for posting until `finish` lets it go, so `finish` is scheduled
      // before anything that can throw.
      later(state, async () => {
        await deps.poster.finish(state.root, state.id, token)
      })
      for (const id of ids) state.checked.delete(id)
      await redraw(event.viewer.id, event.view)
    }),
  }

  const panel: SurfacePanel<SharedModel> = definePanel<SharedModel>({
    id: PANEL_ID,
    layout,
    async load(workspaceId) {
      await start()
      if (workspaceId) {
        try {
          const { root, folder } = await projects.of(workspaceId)
          hereOf.set(workspaceId, remember(root))
          folderOf.set(workspaceId, folder)
          // The workspace's own project is listed in its own filter, even before it has a review.
          // Other workspaces list it once it has one, which every change brings them.
          if (!rows.has(root)) await readRows(root)
        } catch (error) {
          // A workspace with no project folder sees every project's reviews, and starts none.
          if (!(error instanceof read.OpError)) throw error
        }
      }
      // From here every change is written to this workspace's model too, so the list that it starts with is never stale.
      loaded.add(workspaceId)
      return sharedModel(workspaceId)
    },
    view({ workspaceId, invoker }) {
      const here = workspaceId ? (hereOf.get(workspaceId) ?? '') : ''
      return {
        project: here || ALL,
        // BuildDog refuses every action of a device that may only look, so it is shown none.
        canOperate: invoker.clientId === 'owner' || invoker.grants.includes('extension:operate'),
        // The reader draws nothing whose condition reads a path that holds nothing, so the
        // draft is held as empty, and the start buttons can tell whether an address was typed.
        draft: '',
        reviewers: reviewerRows(reviewerChoice),
        canAdd: reviewerChoice.length < LIMITS.reviewers,
        sendAgent: agentOnly(sendAgent),
        // The start that a press of this viewer uses, once.
        once: randomUUID(),
        drawer: false,
        title: 'Review',
        detail: EMPTY_DETAIL,
      }
    },
    actions,
  })

  return {
    panel,
    changed,
    /** Resolves once every change so far has reached the panel's viewers. */
    async idle(): Promise<void> {
      do {
        await Promise.allSettled([...working])
        await queue
        await panel.settled()
      } while (working.size > 0)
    },
  }
}

export type ReviewsPanel = ReturnType<typeof createPanel>
