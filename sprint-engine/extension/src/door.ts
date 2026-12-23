// The board's door, a surface that the worker owns and every BuildDog client
// draws with its own controls, full window: the desktop window, a paired
// window, a browser tab and the phone.
//
// The board is one for the machine: it holds every project's tasks, and each
// viewer chooses what it shows (see board.ts) by pressing a row of BuildDog's
// sidebar. The rows are in the door's shared model at `/nav`: All tasks, then
// each project's features under the project's name, with their progress.
// A press selects the row in that viewer at once and reaches the worker as
// `nav.select`, and the viewer's filter is that row's id. The door opens on
// the row that was chosen last.
//
// A door belongs to no workspace, so it has one shared model, under the
// workspace id null, which holds the cards of every filter that a viewer
// shows. Whatever the door does to a task, it does in that task's own project,
// because each task names its project itself.
//
// A card's move is drawn at once by the viewer and sent on release. The worker
// applies it to the store, or refuses it with a sentence, and the card goes
// back. An agent's change through the tools commits to the store like the
// owner's, and the launcher hears every commit, so it reaches every open board.
//
// The builders are used rather than JSX, because BuildDog loads a worker from
// source with its types stripped and does not compile JSX in it.

import { AsyncResource } from 'node:async_hooks'

import type { ModuleStorageService } from '@builddog/extension-sdk'
import {
  action,
  AgentIcon,
  AgentPicker,
  Board,
  BoardCard,
  Box,
  bind,
  Button,
  call,
  Collapsible,
  DateTimeInput,
  Dialog,
  Drawer,
  definePanel,
  each,
  Icon,
  IconButton,
  Input,
  type JsonObject,
  Lane,
  Link,
  List,
  ListItem,
  Markdown,
  Menu,
  MenuItem,
  RelativeTime,
  Row,
  Select,
  Stack,
  type SurfaceActionEvent,
  type SurfaceNode,
  type SurfacePanel,
  type SurfaceViewActionEvent,
  Switch,
  Text,
  Textarea,
} from '@builddog/extension-sdk/surfaces'

import {
  agentWords,
  archivedView,
  boardAgent,
  type BoardState,
  type CardModel,
  countsFor,
  DETAIL_BUDGET,
  detailView,
  EDIT_BUDGET,
  editOf,
  EVERY,
  featureFilter,
  filterKnown,
  fittedModel,
  type Keep,
  NO_BOARD_AGENT,
  picksUp,
  projectKey,
  projectOfFilter,
  projectOfKey,
  projectOptions,
  searchFilter,
  startableFor,
  startAllWords,
} from './board'
import { LANE_LOOK, pullRequestNumber } from './cards'
import { chatTarget } from './detail'
import type { Engine, Guard } from './engine'
import { OpError } from './errors'
import type { Launcher } from './launcher'
import { DEFAULT_SETTINGS, LANE_TITLES, LANES, type Lane as LaneId, LIMITS, MAX_AGENTS_LIMIT, type TaskRow } from './model'
import type { Owner, OwnerAnswer, StartInput, TaskDetail } from './owner'
import type { Projects } from './projects'
import type { LimitSource } from './sources'

/** The door's id in extension.json. */
export const DOOR_ID = 'board'
/** Where the row that was chosen last is kept, in the extension's own storage, so that the door opens on it. */
export const FILTER_KEY = 'door.filter'
/** Where the board remembers how it is drawn: as a list, or as lanes side by side. */
export const LAYOUT_KEY = 'door.layout'

/** The longest description that the edit's field takes. */
const EDIT_MAX = 16_000

/** The longest text that the search takes. */
const SEARCH_MAX = 80

type Value = JsonObject[string]
type Event = SurfaceActionEvent<JsonObject>

const equals = (a: Value | ReturnType<typeof bind> | ReturnType<typeof call>, b: Value | ReturnType<typeof bind> | ReturnType<typeof call>) =>
  call('equals', { a, b })
const not = (value: ReturnType<typeof bind> | ReturnType<typeof call>) => call('not', { value })
const both = (...values: Array<ReturnType<typeof bind> | ReturnType<typeof call>>) => call('and', { values })
const filled = (path: string) => not(equals(bind(path), ''))
/** Whether the viewer may change the board. A viewer that may only look is refused every action, so it is shown none. */
const may = bind('/view/canOperate')

// --- The layout ------------------------------------------------------------

/** One card, drawn from an item of its lane, for the viewers whose filter it is in. */
function card(): SurfaceNode {
  const id = bind('id')
  return BoardCard({
    cardId: id,
    title: bind('title'),
    description: bind('line'),
    draggable: both(may, bind('task')),
    visible: call('includes', { list: bind('in'), value: bind('/view/shown') }),
    selected: equals(id, bind('/view/open')),
    onPress: action('task.open', { context: { id } }),
    children: [
      AgentIcon({ cli: bind('agent/cli'), model: bind('agent/model'), visible: bind('hasAgent') }),
      Icon({ name: 'lifecycle-in-progress', tone: 'accent', label: 'An agent is working on it now', visible: bind('working') }),
      Icon({ name: bind('pullRequest/icon'), label: bind('pullRequest/label'), visible: bind('hasPullRequest') }),
      Text({ text: bind('text'), visible: both(bind('hasText'), not(equals(bind('names'), bind('/view/filter')))) }),
      // While every project is shown, a card says which one it belongs to. Only then does the model hold the name.
      Text({ text: bind('project'), muted: true, visible: equals(bind('/view/filter'), EVERY) }),
      Icon({ name: 'mockup', label: 'It links to a mock-up', visible: bind('mockup') }),
      RelativeTime({ at: bind('since'), format: bind('sinceFormat'), muted: true, visible: bind('hasSince') }),
      Menu({
        label: 'Actions for this task',
        visible: both(may, bind('task')),
        children: [
          MenuItem({
            label: 'Start',
            visible: bind('startable'),
            disabled: not(bind('/view/canStart')),
            onSelect: action('task.start', { context: { id, choice: 'now' } }),
          }),
          MenuItem({ label: 'Archive', onSelect: action('task.archive', { context: { id } }) }),
          MenuItem({ label: 'Delete…', tone: 'danger', onSelect: action('task.askDelete', { context: { id, title: bind('title') } }) }),
        ],
      }),
    ],
  })
}

/** How many agents a person can choose to work at once. */
const MAX_AGENTS_CHOICES = Array.from({ length: MAX_AGENTS_LIMIT }, (_, at) => at + 1)

const header = Row({
  justify: 'between',
  align: 'center',
  gap: 'md',
  wrap: true,
  children: [
    Box({
      direction: 'row',
      gap: 'sm',
      align: 'center',
      grow: true,
      visible: may,
      children: [
        Box({
          grow: true,
          maxWidth: 480,
          children: Input({
            label: 'Add a task',
            labelHidden: true,
            placeholder: 'Add a task',
            maxLength: LIMITS.title,
            value: bind('/view/draft'),
            // While a feature is shown, the task goes in it. While every task is shown, a project's button adds it.
            onSubmit: action('task.add'),
          }),
        }),
        // While every project is shown, a button for each project adds the task there. Each button is an item of the
        // joined list `/addTo`, so on a board merged from several machines it adds the task on its own project's machine.
        Row({
          gap: 'sm',
          wrap: true,
          visible: both(may, equals(bind('/view/filter'), EVERY), filled('/view/draft')),
          children: each(
            '/addTo',
            'value',
            Button({
              text: bind('label'),
              variant: 'outline',
              onPress: action('task.add', { context: { project: bind('value'), title: bind('/view/draft') } }),
            }),
          ),
        }),
      ],
    }),
    Row({
      gap: 'xs',
      align: 'center',
      children: [
        // It looks through the row that is chosen, as the person types.
        Input({
          label: 'Search these tasks',
          labelHidden: true,
          type: 'search',
          visible: may,
          placeholder: 'Search',
          maxLength: SEARCH_MAX,
          value: bind('/view/search'),
          onChange: action('view.search'),
        }),
        Button({
          text: bind('/view/startAll'),
          variant: 'outline',
          visible: both(may, filled('/view/startAll')),
          disabled: not(bind('/view/canStart')),
          onPress: action('tasks.start'),
        }),
        // The same cards are drawn either way, so changing the layout keeps the person's place.
        ...(['lanes', 'list'] as const).map((layout) =>
          Button({
            text: layout === 'lanes' ? 'Board' : 'List',
            variant: 'ghost',
            tooltip: layout === 'lanes' ? 'Show the lanes side by side' : 'Show the tasks as a list',
            visible: not(equals(bind('/view/layout'), layout)),
            onPress: action('view.layout', { context: { layout } }),
          }),
        ),
        // BuildDog refuses every action of a viewer that may only look, opening the archive too.
        IconButton({ icon: 'lifecycle-archived', label: 'Archived tasks', variant: 'ghost', visible: may, onPress: action('archive.open') }),
      ],
    }),
  ],
})

/**
 * How agents work on the board, under the header, in a group that opens
 * when it is pressed. It is part of the page and not a dialog, because a dialog
 * belongs to one machine, and these settings go to every machine that the board
 * shows. The controls are in the page while the group is closed too: a change
 * reaches only the machines whose page holds the control, and one that joined
 * after the group was opened would miss it.
 */
const agentSettings = Collapsible({
  title: 'Agents',
  description: bind('/view/agentWords'),
  children: Row({
  gap: 'md',
  align: 'center',
  wrap: true,
  children: [
    Text({ text: NO_BOARD_AGENT, muted: true, visible: not(bind('/settings/hasCli')) }),
    AgentPicker({
      label: 'Agent for the board’s tasks',
      // Each viewer's own copy, as with the switch below.
      cli: bind('/view/agent/cli'),
      model: bind('/view/agent/model'),
      disabled: not(may),
      onChange: action('settings.agent'),
    }),
    Switch({
      label: 'Agents pick up ready tasks',
      // Each viewer's own copy, which the worker writes again when a change is refused, since a switch keeps what it was set to.
      checked: bind('/view/pickUp'),
      disabled: call('or', { values: [not(bind('/settings/hasCli')), not(may), not(bind('/view/canStart'))] }),
      onChange: action('settings.pickUp'),
    }),
    Select({
      label: 'How many agents work at once',
      labelHidden: true,
      options: MAX_AGENTS_CHOICES.map((most) => ({ value: String(most), label: `${most} at a time` })),
      value: bind('/view/maxAgents'),
      disabled: call('or', { values: [not(may), not(bind('/view/canStart'))] }),
      onChange: action('settings.maxAgents'),
    }),
  ],
}),
})

// A lane's cards are its template alone, so that BuildDog draws a move ahead
// of the worker's answer, and its count follows the move.
const board = Board({
  label: 'Tasks',
  layout: bind('/view/layout'),
  onMove: action('board.move'),
  children: LANES.map((lane) =>
    Lane({
      laneId: lane,
      title: LANE_TITLES[lane],
      icon: LANE_LOOK[lane].icon,
      emptyText: LANE_LOOK[lane].emptyText,
      count: bind(`/view/counts/${lane}`),
      // A list opens on the work that is left.
      defaultOpen: lane !== 'done',
      children: each(`/lanes/${lane}`, 'id', card()),
    }),
  ),
})

const task = (path: string) => bind(`/view/task/${path}`)
const taskId = task('id')
const editing = bind('/view/editing')
const required = (path: string, message: string) => [{ condition: call('required', { value: bind(path) }), message }]

const taskPane = Stack({
  gap: 'md',
  visible: equals(bind('/view/mode'), 'task'),
  children: [
    Row({
      justify: 'between',
      align: 'center',
      gap: 'sm',
      children: [
        Text({ text: task('project'), muted: true }),
        Row({
          gap: 'xs',
          align: 'center',
          visible: both(task('live'), not(editing), may),
          children: [
            Button({
              text: 'Start',
              icon: 'play',
              variant: 'solid',
              tone: 'accent',
              visible: task('startable'),
              disabled: not(bind('/view/canStart')),
              onPress: action('task.start', { context: { id: taskId, choice: 'now' } }),
            }),
            Menu({
              label: 'More for this task',
              children: [
                IconButton({ icon: 'more', label: 'More for this task', variant: 'ghost' }),
                MenuItem({ label: 'Edit', icon: 'edit', onSelect: action('task.editStart', { context: { id: taskId } }) }),
                MenuItem({ label: 'Archive', icon: 'lifecycle-archived', onSelect: action('task.archive', { context: { id: taskId } }) }),
                MenuItem({
                  label: 'Delete…',
                  icon: 'delete',
                  tone: 'danger',
                  onSelect: action('task.askDelete', { context: { id: taskId, title: task('title') } }),
                }),
              ],
            }),
          ],
        }),
      ],
    }),
    Text({ text: task('review'), weight: 'medium', visible: task('hasReview') }),
    Stack({
      gap: 'sm',
      visible: both(task('inReview'), not(editing), may),
      children: [
        Textarea({
          label: 'What the agent should change',
          labelHidden: true,
          placeholder: 'Tell the agent what to change',
          rows: 3,
          maxLength: LIMITS.note,
          value: bind('/view/reply'),
        }),
        Row({
          gap: 'sm',
          children: [
            Button({ text: 'Approve', variant: 'solid', tone: 'accent', onPress: action('task.done', { context: { id: taskId } }) }),
            Button({
              text: 'Ask for changes',
              variant: 'outline',
              checks: required('/view/reply', 'Write what the agent should change first.'),
              disabled: not(bind('/view/canSend')),
              onPress: action('task.sendBack', { context: { id: taskId, note: bind('/view/reply') } }),
            }),
          ],
        }),
      ],
    }),
    Text({ text: bind('/view/notice'), tone: 'warning', visible: filled('/view/notice') }),
    Markdown({ content: task('body'), visible: both(task('hasBody'), not(editing)) }),
    Text({ text: 'The rest of the description is not shown here.', muted: true, visible: both(task('bodyCut'), not(editing)) }),
    Stack({
      gap: 'sm',
      visible: editing,
      children: [
        Input({
          label: 'Title',
          labelHidden: true,
          maxLength: LIMITS.title,
          value: bind('/view/edit/title'),
          checks: required('/view/edit/title', 'A task needs a title.'),
        }),
        Textarea({ label: 'Description', labelHidden: true, rows: 12, maxLength: EDIT_MAX, value: bind('/view/edit/body') }),
        Row({
          gap: 'sm',
          children: [
            Button({
              text: 'Save',
              variant: 'solid',
              tone: 'accent',
              checks: required('/view/edit/title', 'A task needs a title.'),
              onPress: action('task.editSave', { context: { id: taskId, title: bind('/view/edit/title'), body: bind('/view/edit/body') } }),
            }),
            Button({ text: 'Cancel', variant: 'ghost', onPress: action('task.editCancel', { context: { id: taskId } }) }),
          ],
        }),
      ],
    }),
    Row({
      gap: 'sm',
      visible: both(task('archived'), may),
      children: [
        Button({ text: 'Restore', variant: 'outline', onPress: action('task.restore', { context: { id: taskId } }) }),
        Button({
          text: 'Delete…',
          variant: 'ghost',
          tone: 'danger',
          onPress: action('task.askDelete', { context: { id: taskId, title: task('title') } }),
        }),
      ],
    }),
    // A card is dragged to another lane, and where it cannot be, on a touch screen, this moves it.
    Select({
      label: 'Lane',
      labelHidden: true,
      options: LANES.map((lane) => ({ value: lane, label: LANE_TITLES[lane] })),
      value: task('lane'),
      visible: both(task('live'), not(editing)),
      disabled: not(may),
      onChange: action('task.lane', { context: { id: taskId } }),
    }),
    Select({
      label: 'When it starts',
      labelHidden: true,
      options: task('startOptions'),
      value: task('start'),
      visible: task('showStart'),
      disabled: call('or', { values: [not(may), not(bind('/view/canStart'))] }),
      onChange: action('task.start', { context: { id: taskId } }),
    }),
    DateTimeInput({
      label: 'Start at',
      labelHidden: true,
      value: task('startAt'),
      min: task('startMin'),
      visible: both(task('showStart'), equals(task('start'), 'at')),
      disabled: call('or', { values: [not(may), not(bind('/view/canStart'))] }),
      onChange: action('task.startAt', { context: { id: taskId } }),
    }),
    Row({
      gap: 'sm',
      align: 'center',
      visible: task('live'),
      children: [
        AgentPicker({
          label: 'Agent for this task',
          cli: task('agent/cli'),
          model: task('agent/model'),
          disabled: not(may),
          onChange: action('task.agent', { context: { id: taskId } }),
        }),
        Button({
          text: 'Use the board’s agent',
          variant: 'ghost',
          visible: both(task('hasOwnAgent'), may),
          onPress: action('task.agentClear', { context: { id: taskId } }),
        }),
      ],
    }),
    Stack({
      gap: 'xs',
      children: [
        Stack({
          gap: 'xs',
          children: each(
          '/view/task/links',
          'key',
          Row({
            gap: 'sm',
            align: 'center',
            children: [
              AgentIcon({ cli: bind('agent/cli'), model: bind('agent/model'), visible: bind('isAgent') }),
              Icon({ name: bind('icon'), label: bind('label'), visible: not(bind('isAgent')) }),
              Link({ text: bind('text'), href: bind('href'), visible: bind('isHref') }),
              Link({ text: bind('text'), onPress: call('openChat', { id: bind('chat/agentId'), workspaceId: bind('chat/workspaceId') }), visible: bind('isChat') }),
              Text({ text: bind('text'), visible: bind('isText') }),
            ],
          }),
          ),
        }),
        Text({ text: task('hiddenLinks'), muted: true, visible: task('hasHiddenLinks') }),
        Input({
          label: 'Add a link',
          labelHidden: true,
          placeholder: 'Add a link',
          maxLength: LIMITS.url,
          value: bind('/view/link'),
          visible: both(task('live'), may),
          onSubmit: action('task.link', { context: { id: taskId } }),
        }),
      ],
    }),
    Stack({
      gap: 'xs',
      visible: may,
      children: [
        Textarea({ label: 'A note', labelHidden: true, placeholder: 'Write a note', rows: 2, maxLength: LIMITS.note, value: bind('/view/note') }),
        Row({
          justify: 'end',
          children: Button({
            text: 'Add the note',
            variant: 'outline',
            checks: required('/view/note', 'Write the note first.'),
            onPress: action('task.note', { context: { id: taskId, text: bind('/view/note'), seen: task('logSize') } }),
          }),
        }),
      ],
    }),
    Stack({
      gap: 'sm',
      children: [
        Stack({
          gap: 'sm',
          children: each(
          '/view/task/notes',
          'key',
          Stack({
            gap: 'xs',
            children: [
              Row({
                gap: 'sm',
                align: 'center',
                children: [
                  AgentIcon({ cli: bind('cli'), visible: bind('isAgent') }),
                  Text({ text: bind('who'), weight: 'medium', visible: not(bind('isAgent')) }),
                  RelativeTime({ at: bind('at'), muted: true }),
                ],
              }),
              Text({ text: bind('text') }),
            ],
          }),
          ),
        }),
        Text({ text: task('hiddenNotes'), muted: true, visible: task('hasHiddenNotes') }),
      ],
    }),
  ],
})

const archivePane = Stack({
  gap: 'sm',
  visible: equals(bind('/view/mode'), 'archive'),
  children: [
    List({
      label: 'Archived tasks',
      children: each(
        '/view/archived',
        'id',
        ListItem({ title: bind('title'), description: bind('project'), onPress: action('task.open', { context: { id: bind('id') } }) }),
      ),
    }),
    Text({ text: bind('/view/archivedMore'), muted: true, visible: filled('/view/archivedMore') }),
  ],
})

/** The dialog that the sidebar's "New feature" row opens: a name, and the project while every project is shown. */
const featureContext = { context: { name: bind('/view/featureDraft'), project: bind('/view/featureProject') } }
const featureDialog = Dialog({
  title: 'New feature',
  open: bind('/view/featureDialog'),
  confirmLabel: 'Add the feature',
  confirmTone: 'accent',
  cancelLabel: 'Cancel',
  onConfirm: action('feature.add', featureContext),
  children: Stack({
    gap: 'sm',
    children: [
      Input({
        label: 'The feature’s name',
        labelHidden: true,
        placeholder: 'Name the feature',
        maxLength: LIMITS.featureName,
        value: bind('/view/featureDraft'),
        onSubmit: action('feature.add', featureContext),
      }),
      Select({
        label: 'The project that the feature belongs to',
        labelHidden: true,
        options: bind('/projects'),
        value: bind('/view/featureProject'),
        visible: equals(bind('/view/filter'), EVERY),
      }),
    ],
  }),
})

export const boardLayout = Stack({
  gap: 'md',
  children: [
    header,
    agentSettings,
    board,
    Drawer({
      title: bind('/view/title'),
      open: bind('/view/drawer'),
      // The list stays in use while a task is open.
      placement: 'beside',
      onClose: action('drawer.close'), children: [taskPane, archivePane] }),
    Dialog({
      title: 'Delete this task?',
      open: bind('/view/confirm'),
      confirmLabel: 'Delete',
      confirmTone: 'danger',
      cancelLabel: 'Keep it',
      onConfirm: action('task.delete', { context: { id: bind('/view/deleting/id') } }),
      children: Text({ text: bind('/view/deleting/words') }),
    }),
    featureDialog,
  ],
})


// --- The worker's side -------------------------------------------------------

export type BoardDoorDeps = {
  engine: Engine
  launcher: Launcher
  owner: Owner
  projects: Projects
  limits: LimitSource
  storage: ModuleStorageService
  now: () => number
  log: (message: string) => void
}

/** What a viewer's drawer shows: a task, with the marks of an edit while one is open, or the archive. */
type Drawn = { kind: 'task'; id: string; edit?: { titleWas: string; bodyMark: string } } | { kind: 'archive' }

type ViewEvent = SurfaceViewActionEvent<JsonObject>
type Layout = 'list' | 'lanes'

const asJson = (value: unknown): JsonObject => value as JsonObject
const textOf = (value: Value | undefined): string => (typeof value === 'string' ? value : '')
const isLane = (value: unknown): value is LaneId => typeof value === 'string' && (LANES as readonly string[]).includes(value)
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const HOUR = 3_600_000
/** How long the same add or note from one viewer counts as a second press of the first, when the press names no revision. */
const REPEAT_MS = 5_000
/** How long a press is remembered by its revision, which is only to keep the list short. */
const PRESS_KEPT_MS = 60_000
const CREATE_REFUSED = 'This would start an agent, which needs the right to create chats in BuildDog. This window does not have it.'
const OPERATE_REFUSED = 'This would stop or message the chat that works on this task, which needs the right to operate chats in BuildDog. This window does not have it.'
const CHOOSE_PROJECT = 'Press the button of the project that the task goes in.'
const NO_PROJECT = 'Open a project in BuildDog first, so that the board has one to add to.'
/** How many of the tasks that a viewer just added or moved its lanes keep drawn. */
const KEPT = 10

const isLayout = (value: unknown): value is Layout => value === 'list' || value === 'lanes'

export type BoardDoor = ReturnType<typeof createBoardDoor>

export function createBoardDoor(deps: BoardDoorDeps) {
  const { engine, launcher, owner, projects } = deps

  /** Each viewer's filter. A viewer that has not pressed a row shows the one that the door opened on. */
  const filters = new Map<string, string>()
  /** What each viewer searches for in its row; a viewer that searches for nothing has none. */
  const searches = new Map<string, string>()
  /** The row that was chosen last, which a new viewer opens on. */
  let remembered = EVERY
  /** How the board was drawn last, which a new viewer opens with. */
  let layout: Layout = 'list'
  const drawers = new Map<string, Drawn>()
  /** Whether the door's shared model is loaded, which every change is written to. */
  let loaded = false
  /** What each viewer was last sent at a path that only the worker writes, so that an unchanged value is not sent again. */
  const told = new Map<string, Map<string, string>>()
  /**
   * The adds and notes that each viewer made lately. A press that is sent
   * twice, such as a second Enter before the field was emptied, carries the
   * same text at the same revision of the model, and is refused rather than
   * done twice. A second real add comes after the viewer drew the first one,
   * which changed the model, and a second real note names the longer log that
   * the viewer saw, so both go in, however soon. Only a press that names no
   * revision falls back to counting a repeat within a few seconds.
   */
  const recent = new Map<string, number>()
  const again = (event: Event, what: string): boolean => {
    const now = deps.now()
    for (const [key, until] of recent) if (now > until) recent.delete(key)
    const marked = Number.isFinite(event.revision)
    const key = marked ? `${event.viewer.id}\n${event.revision}\n${what}` : `${event.viewer.id}\n${what}`
    if (recent.has(key)) return true
    recent.set(key, now + (marked ? PRESS_KEPT_MS : REPEAT_MS))
    return false
  }
  const forgetPress = (event: Event, what: string): void => {
    recent.delete(`${event.viewer.id}\n${event.revision}\n${what}`)
    recent.delete(`${event.viewer.id}\n${what}`)
  }
  /** Runs a press that `again` let through, and forgets it unless it was done, even when the operation throws, so that it may be tried again. */
  const pressed = async <R>(event: Event, what: string, run: () => Promise<OwnerAnswer<R>>): Promise<OwnerAnswer<R>> => {
    let answer: OwnerAnswer<R> | undefined
    try {
      answer = await run()
      return answer
    } finally {
      if (!answer?.ok) forgetPress(event, what)
    }
  }
  /** The tasks that each viewer has just added or moved, the newest last, which its lanes draw even when they are cut. */
  const kept = new Map<string, string[]>()
  const keepFor = (viewerId: string, id: string): void => {
    const ids = (kept.get(viewerId) ?? []).filter((each) => each !== id)
    kept.set(viewerId, [...ids, id].slice(-KEPT))
  }
  /** For each filter, the tasks that its viewers keep: what they just added or moved, and what their drawers show. */
  const keepOf = (): Keep => {
    const keep = new Map<string, Set<string>>()
    for (const viewer of door.viewers()) {
      const drawn = drawers.get(viewer.id)
      const ids = [...(kept.get(viewer.id) ?? []), ...(drawn?.kind === 'task' ? [drawn.id] : [])]
      if (ids.length === 0) continue
      const filter = shownBy(viewer.id)
      const set = keep.get(filter) ?? new Set<string>()
      for (const id of ids) set.add(id)
      keep.set(filter, set)
    }
    return keep
  }
  let state: BoardState = { rows: [], features: [], projects: [], settings: DEFAULT_SETTINGS, working: new Set(), now: deps.now() }

  const readBoard = async (): Promise<BoardState> => {
    const [index, settings, activity, open] = await Promise.all([
      engine.readIndex(),
      engine.settings(),
      launcher.activity(),
      projects.open().catch((error: unknown) => {
        deps.log(`Sprint Engine could not list the open projects: ${messageOf(error)}`)
        return [] as string[]
      }),
    ])
    // A project is listed while it has tasks or features, or while one of its workspaces is open.
    const known = [...new Set([...index.rows.map((row) => row.project), ...index.features.map((feature) => feature.project), ...open])]
    return { rows: index.rows, features: index.features, projects: known, settings, working: new Set(activity.working), now: deps.now() }
  }

  const filterOf = (viewerId: string): string => filters.get(viewerId) ?? remembered
  /** The filter whose cards a viewer draws: its row, or its search in that row. */
  const shownBy = (viewerId: string): string => {
    const text = searches.get(viewerId)
    return text ? searchFilter(filterOf(viewerId), text) : filterOf(viewerId)
  }
  /** The filters that the shared model holds cards for: every viewer's, and the one that a new viewer opens on. */
  const wanted = (): string[] => [remembered, ...door.viewers().map((viewer) => shownBy(viewer.id))]
  /** The key of the project that a new task or feature goes in, when the viewer has chosen none: the first project. */
  const firstProject = (): string => projectOptions(state)[0]?.value ?? ''
  const mayOperate = (event: Event | ViewEvent): boolean =>
    event.viewer.invoker.clientId === 'owner' || event.viewer.invoker.grants.includes('extension:operate')

  // --- Writing a viewer's view -------------------------------------------------

  /** Whether a viewer is still subscribed; one that has left is written nothing more. */
  const present = (viewerId: string): boolean => door.viewers().some((viewer) => viewer.id === viewerId)

  const put = (viewerId: string, path: string, value: Value): void => {
    if (!present(viewerId)) return
    const json = JSON.stringify(value)
    if (told.get(viewerId)?.get(path) === json) return
    door.view(viewerId).write(path, value)
    // Recorded only once it was written, so that a write that failed is sent again next time.
    let mine = told.get(viewerId)
    if (!mine) {
      mine = new Map()
      told.set(viewerId, mine)
    }
    mine.set(path, json)
  }
  const forget = (viewerId: string, path: string): void => {
    told.get(viewerId)?.delete(path)
  }

  /** Shows a viewer the cards of its row, or of its search in that row, with what the board counts for them. The model holds the cards already. */
  const showCards = (viewerId: string): void => {
    const shown = shownBy(viewerId)
    put(viewerId, '/view/shown', shown)
    put(viewerId, '/view/counts', countsFor(state.rows, shown))
    put(viewerId, '/view/startAll', startAllWords(state.rows, shown))
  }

  /** Shows a row of the sidebar in a viewer, without the search that it had in another row. The model holds the row's cards already. */
  const showFilter = (viewerId: string, filter: string): void => {
    if (!present(viewerId)) return
    const view = door.view(viewerId)
    view.write('/view/filter', filter)
    view.write('/view/nav/selected', filter)
    view.write('/view/search', '')
    showCards(viewerId)
  }

  const showDetail = (viewerId: string, detail: TaskDetail, drawn: Extract<Drawn, { kind: 'task' }>): void => {
    const view = detailView(
      detail,
      state,
      deps.limits.supported(),
      drawn.edit ? { withBody: false, budget: DETAIL_BUDGET - EDIT_BUDGET } : {},
    )
    put(viewerId, '/view/task', asJson(view))
    put(viewerId, '/view/title', view.title)
  }

  const closeDrawer = (viewerId: string): void => {
    drawers.delete(viewerId)
    forget(viewerId, '/view/task')
    if (!present(viewerId)) return
    const view = door.view(viewerId)
    view.write('/view/drawer', false)
    view.write('/view/open', '')
    view.write('/view/editing', false)
    view.remove('/view/edit')
  }

  /** Draws a viewer's drawer again from the store; `fresh` sends it even when it seems unchanged, to take back what the viewer changed in it. */
  const redraw = async (viewerId: string, fresh = false): Promise<void> => {
    const drawn = drawers.get(viewerId)
    if (!drawn) return
    if (drawn.kind === 'archive') {
      const { rows, more } = archivedView(state, filterOf(viewerId))
      put(viewerId, '/view/archived', asJson(rows) as unknown as Value)
      put(viewerId, '/view/archivedMore', more)
      return
    }
    const answer = await owner.run('task.detail', { id: drawn.id })
    // The viewer may have closed the drawer, or opened another task, meanwhile.
    if (drawers.get(viewerId) !== drawn) return
    if (!answer.ok) {
      closeDrawer(viewerId)
      return
    }
    if (fresh) forget(viewerId, '/view/task')
    showDetail(viewerId, answer.result, drawn)
  }

  // --- Publishing ---------------------------------------------------------------
  //
  // One publish runs at a time. A change while one runs marks the board dirty,
  // and the publish runs once more, so the last change is always drawn.

  let running: Promise<void> | null = null
  let dirty = false
  // BuildDog ends a call when it answers, and refuses anything that work set
  // going by that call asks of it afterwards. A publish reads the board after
  // the call that set it going (an agent's tool call, a viewer's action or the
  // door's load) may have answered, so it runs as the worker's own work. The
  // door is made in `activate`, and a background worker's own work may call
  // BuildDog at any time.
  const ownWork = new AsyncResource('sprint-board')

  const publishOnce = async (): Promise<void> => {
    if (!loaded) return
    // What belonged to viewers that have gone is dropped first, so that the board is read without them.
    const live = new Set(door.viewers().map((viewer) => viewer.id))
    for (const map of [filters, searches, drawers, told, kept]) for (const id of [...map.keys()]) if (!live.has(id)) map.delete(id)
    if (live.size === 0 && door.forget(null)) {
      // Nobody views the door, so its model is let go, and loads afresh when a viewer comes back.
      loaded = false
      return
    }
    state = await readBoard()
    // A feature or a project with nothing left on the board is no longer a row: its viewers show every task.
    const gone = new Set<string>()
    if (!filterKnown(remembered, state)) remembered = EVERY
    for (const [viewerId, filter] of filters) {
      if (filterKnown(filter, state)) continue
      filters.set(viewerId, EVERY)
      searches.delete(viewerId)
      gone.add(viewerId)
    }
    try {
      door.model(null).replace(asJson(fittedModel(state, wanted(), keepOf())))
    } catch {
      // The model is still loading, and its load reads the board itself.
    }
    // One viewer that cannot be written to, or that leaves meanwhile, does not keep the others from being drawn.
    for (const viewer of door.viewers()) {
      if (!present(viewer.id)) continue
      try {
        if (gone.has(viewer.id)) showFilter(viewer.id, EVERY)
        else showCards(viewer.id)
        put(viewer.id, '/view/pickUp', picksUp(state.settings))
        put(viewer.id, '/view/agent', boardAgent(state.settings))
        put(viewer.id, '/view/maxAgents', String(state.settings.maxAgents))
        put(viewer.id, '/view/agentWords', agentWords(state.settings))
        await redraw(viewer.id)
      } catch (error) {
        deps.log(`Sprint Engine could not draw the board for one viewer: ${messageOf(error)}`)
      }
    }
  }

  const publish = (): Promise<void> => {
    dirty = true
    running ??= ownWork.runInAsyncScope(async () => {
      try {
        while (dirty) {
          dirty = false
          try {
            await publishOnce()
          } catch (error) {
            deps.log(`Sprint Engine could not draw the board: ${messageOf(error)}`)
          }
        }
      } finally {
        running = null
      }
    })
    return running
  }

  /**
   * Shows a filter in a viewer that chose it. The viewers that have not
   * pressed a row keep the one that they show, and the door opens on this one
   * next time, unless the viewer may only look.
   */
  const choose = async (event: Event | ViewEvent, filter: string): Promise<void> => {
    for (const viewer of door.viewers()) if (!filters.has(viewer.id)) filters.set(viewer.id, remembered)
    filters.set(event.viewer.id, filter)
    searches.delete(event.viewer.id)
    // The model takes the filter's cards before the viewer shows it.
    await publish()
    showFilter(event.viewer.id, filter)
    if (!mayOperate(event) || remembered === filter) return
    remembered = filter
    const stored = await deps.storage.set({ key: FILTER_KEY, value: filter })
    if (!stored.ok) deps.log(`Sprint Engine could not remember the row that was chosen: ${stored.message}`)
  }

  /** Answers an owner's operation: true when it was done, else the action is refused with its sentence. */
  const done = <R>(answer: OwnerAnswer<R>, event: Event): answer is { ok: true; result: R } => {
    if (answer.ok) return true
    event.edit.refuse(answer.message)
    return false
  }

  // --- Rights to chats -----------------------------------------------------------
  //
  // The board's queue creates chats, and sends to or stops them, as the
  // worker's own work, which BuildDog no longer checks against the viewer who
  // pressed. So a press that leads to a chat being created needs the right to
  // create chats, and one that sends to or stops a chat that the board started
  // needs the right to operate chats, unless the viewer is the person at the
  // machine. What a change does to a chat depends on the task at that moment,
  // so the check runs under the board's lock, as the change's guard, where no
  // other viewer's press can change the task between the check and the change.

  const holds = (event: Event, grant: 'conversation:create' | 'conversation:operate'): boolean =>
    event.viewer.invoker.clientId === 'owner' || event.viewer.invoker.grants.includes(grant)
  /** Refuses the press unless the viewer may create chats; true when it was refused. */
  const refusedCreate = (event: Event): boolean => {
    if (holds(event, 'conversation:create')) return false
    event.edit.refuse(CREATE_REFUSED)
    return true
  }
  /** Whether a chat that the board started works on the task, or is being started for it. */
  const boardChat = (task: Pick<TaskRow, 'holder' | 'launch'>): boolean => Boolean(task.holder?.ownChat) || (task.launch !== undefined && !task.launch.failed)

  /** The guard of a change that may start, stop or message a chat, for a viewer without both rights to chats. */
  const chatGuard = async (event: Event, change: { kind: 'move'; to: LaneId } | { kind: 'archive' | 'restore' | 'sendBack' }): Promise<Guard | undefined> => {
    const create = holds(event, 'conversation:create')
    const operate = holds(event, 'conversation:operate')
    if (create && operate) return undefined
    // Turning pick-up on is itself refused to such a viewer, so the setting read here is the owner's.
    const { pickUpReady } = await engine.settings()
    const needCreate = (): void => {
      if (!create) throw new OpError('not_allowed', CREATE_REFUSED)
    }
    const needOperate = (): void => {
      if (!operate) throw new OpError('not_allowed', OPERATE_REFUSED)
    }
    return (task) => {
      const starts = pickUpReady || task.start !== undefined
      if (change.kind === 'move') {
        if (change.to === 'ready' && task.lane !== 'ready' && starts) needCreate()
        if ((change.to === 'ready' || change.to === 'triage') && task.lane !== change.to && boardChat(task)) needOperate()
      } else if (change.kind === 'archive') {
        if (!task.archived && task.lane !== 'done' && boardChat(task)) needOperate()
      } else if (change.kind === 'restore') {
        if (task.archived && task.lane === 'ready' && starts) needCreate()
      } else if (task.holder?.ownChat) needOperate()
      // A task that no chat holds goes back to Ready.
      else if (!task.holder && starts) needCreate()
    }
  }
  const guarded = (guard: Guard | undefined): { guard?: Guard } => (guard ? { guard } : {})

  /**
   * Where a card that a viewer dropped goes: before the card that it was
   * dropped in front of, which the worker finds under the board's lock. A card
   * dropped below the last one goes just after the last card that this
   * viewer's filter draws in the lane, rather than after every task that its
   * lane hides, where the viewer would no longer see it. Done keeps the newest
   * first, so a place there means nothing.
   */
  const placeOf = (event: Event, id: string, lane: LaneId, beforeCardId: Value | undefined): Record<string, string | number> => {
    if (lane === 'done') return {}
    // The card that says how many tasks a cut lane hides is always its last, so a drop before it is a drop below the last task.
    if (typeof beforeCardId === 'string' && beforeCardId !== id && !beforeCardId.startsWith('more:')) return { before: beforeCardId }
    const filter = shownBy(event.viewer.id)
    const cards = (event.model.read(`/lanes/${lane}`) ?? []) as unknown as CardModel[]
    const drawn = cards.filter((card) => card.task && card.id !== id && card.in.includes(filter))
    const last = drawn.at(-1)
    // A lane that this viewer draws empty takes the card at its end.
    return last ? { after: last.id } : { index: state.rows.length }
  }

  /**
   * The project of a viewer's filter, or, while it shows every project, the
   * one that the press names: the project of the button that adds a task, or
   * the one chosen in the dialog for a new feature.
   */
  const projectFor = (event: Event, chosen: Value | undefined): string | null => {
    const shown = projectOfFilter(filterOf(event.viewer.id), state)
    if (shown) return shown
    return typeof chosen === 'string' && chosen ? projectOfKey(chosen, state) : null
  }

  // --- The actions --------------------------------------------------------------

  /** Starts a task as soon as an agent is free; false when it was refused. */
  const startNow = async (event: Event, id: Value | undefined): Promise<boolean> => {
    const answer = await owner.run('task.set-start', { id, start: { kind: 'now' } })
    if (!done(answer, event)) return false
    // The board starts only Ready tasks, so Start takes a Triage task there too.
    if (answer.result.lane !== 'triage') return true
    if (!done(await owner.run('task.move', { id: answer.result.id, lane: 'ready', from: 'triage' }), event)) return false
    keepFor(event.viewer.id, answer.result.id)
    return true
  }

  const actions: Record<string, (event: Event) => Promise<void>> = {
    async 'nav.create'(event) {
      // The new feature goes in the project that the viewer shows, or in one that it chooses in the dialog.
      const shown = projectOfFilter(filterOf(event.viewer.id), state)
      const project = shown ? projectKey(shown) : firstProject()
      if (!project) return event.edit.refuse(NO_PROJECT)
      event.view.write('/view/featureDraft', '')
      event.view.write('/view/featureProject', project)
      event.view.write('/view/featureDialog', true)
    },

    async 'feature.add'(event) {
      const name = (textOf(event.context.name) || textOf(event.context.$event)).trim()
      if (!name) return event.edit.refuse('Write a name for the feature first.')
      const project = projectFor(event, event.context.project)
      if (!project) return event.edit.refuse('Choose the project that the feature belongs to.')
      const answer = await owner.run('feature.add', { name }, { project })
      if (!done(answer, event)) return
      event.view.write('/view/featureDialog', false)
      event.view.write('/view/featureDraft', '')
      // The viewer shows the new feature.
      await choose(event, featureFilter(answer.result.id))
    },

    async 'board.move'(event) {
      const move = event.context.$event
      if (!move || typeof move !== 'object' || Array.isArray(move)) return event.edit.refuse('That move could not be read.')
      const id = textOf(move.cardId)
      const to = move.toLaneId
      if (!isLane(to)) return event.edit.refuse('That lane is not on the board.')
      const row = (await engine.readIndex()).rows.find((each) => each.id === id)
      if (!row || row.archived) return event.edit.refuse(`Task ${id} is no longer on the board, so it was not moved.`)
      const from = move.fromLaneId
      const rights = await chatGuard(event, { kind: 'move', to })
      // Another viewer may archive the task meanwhile, so that is checked again under the lock.
      const guard: Guard = (task) => {
        if (task.archived) throw new OpError('conflict', `Task ${task.id} is archived now, so it was not moved.`)
        rights?.(task)
      }
      const answer = await owner.run('task.move', { id, lane: to, ...placeOf(event, id, to, move.beforeCardId), ...(isLane(from) ? { from } : {}) }, { guard })
      if (!done(answer, event)) return
      keepFor(event.viewer.id, id)
      await publish()
    },

    async 'task.add'(event) {
      // Enter in the field sends what it holds; a project's button sends the field's words as `title`.
      const title = textOf(event.context.title ?? event.context.$event).trim()
      if (!title) return event.edit.refuse('Write a title for the task first.')
      const project = projectFor(event, event.context.project)
      if (!project) return event.edit.refuse(firstProject() ? CHOOSE_PROJECT : NO_PROJECT)
      // While a feature is shown, the task goes in it.
      const filter = filterOf(event.viewer.id)
      const feature = filter.startsWith('f:') ? filter.slice(2) : undefined
      const press = `add\n${project}\n${feature ?? ''}\n${title}`
      if (again(event, press)) return event.edit.refuse(`“${title}” was just added.`)
      const answer = await pressed(event, press, () => owner.run('task.add', { title, ...(feature ? { feature } : {}) }, { project }))
      if (!done(answer, event)) return
      keepFor(event.viewer.id, answer.result.id)
      event.view.remove('/view/draft')
      await publish()
    },

    async 'task.open'(event) {
      // The card that says how many tasks a lane hides opens nothing.
      if (textOf(event.context.id).startsWith('more:')) return
      const answer = await owner.run('task.detail', { id: event.context.id })
      if (!done(answer, event)) return
      const drawn: Drawn = { kind: 'task', id: answer.result.task.id }
      drawers.set(event.viewer.id, drawn)
      forget(event.viewer.id, '/view/task')
      forget(event.viewer.id, '/view/archived')
      event.view.remove('/view/archived')
      showDetail(event.viewer.id, answer.result, drawn)
      const { view } = event
      view.write('/view/open', drawn.id)
      view.write('/view/mode', 'task')
      view.write('/view/editing', false)
      view.write('/view/notice', '')
      view.remove('/view/edit')
      view.write('/view/drawer', true)
    },

    async 'drawer.close'(event) {
      closeDrawer(event.viewer.id)
    },

    async 'archive.open'(event) {
      drawers.set(event.viewer.id, { kind: 'archive' })
      forget(event.viewer.id, '/view/archived')
      // A view holds 32 KiB, so it holds the archive or a task, never both.
      forget(event.viewer.id, '/view/task')
      event.view.remove('/view/task')
      await redraw(event.viewer.id)
      put(event.viewer.id, '/view/title', 'Archived tasks')
      const { view } = event
      view.write('/view/open', '')
      view.write('/view/mode', 'archive')
      view.write('/view/drawer', true)
    },

    async 'task.archive'(event) {
      const guard = await chatGuard(event, { kind: 'archive' })
      if (!done(await owner.run('task.archive', { id: event.context.id, archived: true }, guarded(guard)), event)) return
      await publish()
    },

    async 'task.restore'(event) {
      const guard = await chatGuard(event, { kind: 'restore' })
      if (!done(await owner.run('task.archive', { id: event.context.id, archived: false }, guarded(guard)), event)) return
      await publish()
    },

    async 'task.askDelete'(event) {
      const id = textOf(event.context.id)
      const title = textOf(event.context.title) || id
      event.view.write('/view/deleting', { id, words: `“${title}” goes for good, with its notes and links.` })
      event.view.write('/view/confirm', true)
    },

    async 'task.delete'(event) {
      const guard = await chatGuard(event, { kind: 'archive' })
      const answer = await owner.run('task.delete', { id: event.context.id }, guarded(guard))
      event.view.write('/view/confirm', false)
      if (!done(answer, event)) return
      const drawn = drawers.get(event.viewer.id)
      if (drawn?.kind === 'task' && drawn.id === answer.result.id) closeDrawer(event.viewer.id)
      await publish()
    },

    async 'task.lane'(event) {
      const to = event.context.$event
      if (!isLane(to)) return event.edit.refuse('That lane is not on the board.')
      const rights = await chatGuard(event, { kind: 'move', to })
      const guard: Guard = (task) => {
        if (task.archived) throw new OpError('conflict', `Task ${task.id} is archived now, so it was not moved.`)
        rights?.(task)
      }
      // The card goes to the end of its new lane, as a drop below the lane's last card does.
      // The picker shows the lane that it was set to as soon as it is, so the press cannot say the lane that it moves from.
      const answer = await owner.run('task.move', { id: event.context.id, lane: to }, { guard })
      if (!answer.ok) await redraw(event.viewer.id, true)
      if (!done(answer, event)) return
      keepFor(event.viewer.id, answer.result.id)
      await publish()
    },

    async 'task.done'(event) {
      if (!done(await owner.run('task.move', { id: event.context.id, lane: 'done', from: 'in_review' }), event)) return
      event.view.remove('/view/reply')
      await publish()
    },

    async 'task.sendBack'(event) {
      // The note goes to the chat that holds the task; a task that no chat holds goes back to Ready, where the board may start one.
      const guard = await chatGuard(event, { kind: 'sendBack' })
      const answer = await owner.run('task.send-back', { id: event.context.id, note: event.context.note }, guarded(guard))
      if (!done(answer, event)) return
      event.view.remove('/view/reply')
      event.view.write('/view/notice', answer.result.delivered ? '' : (answer.result.reason ?? ''))
      await publish()
    },

    async 'task.note'(event) {
      const text = textOf(event.context.text).trim()
      if (!text) return event.edit.refuse('Write the note first.')
      // The log that the viewer saw tells a second real note from the same press sent twice.
      const press = `note\n${textOf(event.context.id)}\n${String(event.context.seen ?? '')}\n${text}`
      if (again(event, press)) return event.edit.refuse('That note was just added.')
      const answer = await pressed(event, press, () => owner.run('task.note', { id: event.context.id, text }))
      if (!done(answer, event)) return
      event.view.remove('/view/note')
      await publish()
    },

    async 'task.link'(event) {
      const url = textOf(event.context.$event).trim()
      if (!url) return event.edit.refuse('Paste the address of the link first.')
      const kind = chatTarget(url) ? 'chat' : pullRequestNumber(url) !== null ? 'pull_request' : 'other'
      if (!done(await owner.run('task.link', { id: event.context.id, kind, url }), event)) return
      event.view.remove('/view/link')
      await publish()
    },

    async 'task.start'(event) {
      // A Start button names its choice; the picker sends the one that was made.
      const choice = event.context.choice ?? event.context.$event
      // A start at a set time begins on the next whole hour, which the owner then changes.
      const start: StartInput | undefined =
        choice === 'none'
          ? null
          : choice === 'now'
            ? { kind: 'now' }
            : choice === 'reset'
              ? { kind: 'reset' }
              : choice === 'at'
                ? { kind: 'at', at: Math.ceil((deps.now() + 1) / HOUR) * HOUR }
                : undefined
      if (start === undefined) return event.edit.refuse('That start is not one that the board knows.')
      if (start !== null && refusedCreate(event)) {
        await redraw(event.viewer.id, true)
        return
      }
      if (event.context.choice === 'now') {
        if (await startNow(event, event.context.id)) await publish()
        else await redraw(event.viewer.id, true)
        return
      }
      const answer = await owner.run('task.set-start', { id: event.context.id, start })
      if (!answer.ok) await redraw(event.viewer.id, true)
      if (!done(answer, event)) return
      await publish()
    },

    // A search is the viewer's own, and the door does not open on it next time. It is not a view action, because the
    // shared model has to take the cards that match, which a viewer that may only look cannot make it do.
    async 'view.search'(event) {
      const text = textOf(event.context.$event).trim().slice(0, SEARCH_MAX)
      if (text) searches.set(event.viewer.id, text)
      else searches.delete(event.viewer.id)
      // The publish puts the cards that match in the model, and then shows them.
      await publish()
    },

    // Every task that the viewer's row or search shows, and that has not started. The board starts as many at once as it may.
    async 'tasks.start'(event) {
      if (refusedCreate(event)) return
      for (const row of startableFor(state.rows, shownBy(event.viewer.id))) if (!(await startNow(event, row.id))) break
      await publish()
    },

    async 'task.startAt'(event) {
      const at = event.context.$event
      const start: StartInput = typeof at === 'number' ? { kind: 'at', at } : null
      if (start !== null && refusedCreate(event)) {
        await redraw(event.viewer.id, true)
        return
      }
      const answer = await owner.run('task.set-start', { id: event.context.id, start })
      if (!answer.ok) await redraw(event.viewer.id, true)
      if (!done(answer, event)) return
      await publish()
    },

    async 'task.agent'(event) {
      const choice = event.context.$event
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return event.edit.refuse('That agent could not be read.')
      const answer = await owner.run('task.set-agent', {
        id: event.context.id,
        cli: choice.cli,
        ...(typeof choice.model === 'string' ? { model: choice.model } : {}),
      })
      if (!answer.ok) await redraw(event.viewer.id, true)
      if (!done(answer, event)) return
      await publish()
    },

    async 'task.agentClear'(event) {
      if (!done(await owner.run('task.set-agent', { id: event.context.id }), event)) return
      await publish()
    },

    async 'task.editStart'(event) {
      const answer = await owner.run('task.detail', { id: event.context.id })
      if (!done(answer, event)) return
      const edit = editOf(answer.result)
      if (!edit) return event.edit.refuse('This task’s description is too long to edit on the board.')
      const drawn: Drawn = { kind: 'task', id: answer.result.task.id, edit: { titleWas: edit.titleWas, bodyMark: edit.bodyMark } }
      drawers.set(event.viewer.id, drawn)
      event.view.write('/view/edit', edit.draft)
      forget(event.viewer.id, '/view/task')
      showDetail(event.viewer.id, answer.result, drawn)
      event.view.write('/view/editing', true)
    },

    async 'task.editSave'(event) {
      const drawn = drawers.get(event.viewer.id)
      if (drawn?.kind !== 'task' || !drawn.edit || drawn.id !== event.context.id) return event.edit.refuse('Open the task again to edit it.')
      const answer = await owner.run('task.edit', {
        id: drawn.id,
        title: textOf(event.context.title).trim(),
        body: textOf(event.context.body),
        titleWas: drawn.edit.titleWas,
        bodyMark: drawn.edit.bodyMark,
      })
      if (!done(answer, event)) return
      drawers.set(event.viewer.id, { kind: 'task', id: drawn.id })
      event.view.write('/view/editing', false)
      event.view.remove('/view/edit')
      forget(event.viewer.id, '/view/task')
      await publish()
    },

    async 'task.editCancel'(event) {
      const drawn = drawers.get(event.viewer.id)
      if (drawn?.kind === 'task') drawers.set(event.viewer.id, { kind: 'task', id: drawn.id })
      event.view.write('/view/editing', false)
      event.view.remove('/view/edit')
      await redraw(event.viewer.id, true)
    },

    async 'settings.agent'(event) {
      const choice = event.context.$event
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) return event.edit.refuse('That agent could not be read.')
      // A choice without a model is the CLI's default model, so the old CLI's model is cleared.
      const answer = await owner.run('settings.set', { cli: choice.cli, model: typeof choice.model === 'string' ? choice.model : null })
      if (!done(answer, event)) {
        // The picker keeps what was chosen in it, so it is set back to the board's own agent.
        forget(event.viewer.id, '/view/agent')
        put(event.viewer.id, '/view/agent', boardAgent(await engine.settings()))
        return
      }
      await publish()
    },

    async 'settings.pickUp'(event) {
      const on = event.context.$event
      if (typeof on !== 'boolean') return event.edit.refuse('That switch could not be read.')
      const answer = on && refusedCreate(event) ? null : await owner.run('settings.set', { pickUpReady: on })
      if (answer === null || !done(answer, event)) {
        // The switch keeps what it was set to, so it is set back to the board's own setting.
        forget(event.viewer.id, '/view/pickUp')
        put(event.viewer.id, '/view/pickUp', picksUp(await engine.settings()))
        return
      }
      await publish()
    },

    async 'settings.maxAgents'(event) {
      // More places at once may start agents on the tasks that wait.
      const answer = refusedCreate(event) ? null : await owner.run('settings.set', { maxAgents: Number(textOf(event.context.$event)) })
      if (answer === null || !done(answer, event)) {
        forget(event.viewer.id, '/view/maxAgents')
        put(event.viewer.id, '/view/maxAgents', String((await engine.settings()).maxAgents))
        return
      }
      await publish()
    },
  }

  const viewActions: Record<string, (event: ViewEvent) => Promise<void>> = {
    // A press on a row of the sidebar. BuildDog selects the row in the viewer at once; the worker shows its tasks.
    // It changes only the viewer's own view, so a viewer that may only look can choose a row too.
    async 'nav.select'(event) {
      const filter = textOf(event.context.id)
      if (!filterKnown(filter, state)) {
        event.view.write('/view/nav/selected', filterOf(event.viewer.id))
        return event.edit.refuse('That is no longer on the board.')
      }
      await choose(event, filter)
    },
    // Each viewer has its own layout, and the door opens with the one that was chosen last.
    async 'view.layout'(event) {
      const chosen = event.context.layout
      if (!isLayout(chosen)) return event.edit.refuse('That is not a way to draw the board.')
      event.view.write('/view/layout', chosen)
      if (!mayOperate(event) || layout === chosen) return
      layout = chosen
      const stored = await deps.storage.set({ key: LAYOUT_KEY, value: chosen })
      if (!stored.ok) deps.log(`Sprint Engine could not remember how the board is drawn: ${stored.message}`)
    },
  }

  const door: SurfacePanel<JsonObject> = definePanel<JsonObject, JsonObject>({
    id: DOOR_ID,
    layout: boardLayout,
    async load(): Promise<JsonObject> {
      const [stored, drawn] = await Promise.all([deps.storage.get({ key: FILTER_KEY }), deps.storage.get({ key: LAYOUT_KEY })])
      if (drawn.ok && drawn.found && isLayout(drawn.value)) layout = drawn.value
      state = await readBoard()
      const chosen = stored.ok && stored.found && typeof stored.value === 'string' ? stored.value : EVERY
      remembered = filterKnown(chosen, state) ? chosen : EVERY
      loaded = true
      // What changed while the model loaded goes out once it has.
      queueMicrotask(() => {
        void door
          .model(null)
          .ready()
          .then(
            () => publish(),
            () => {},
          )
      })
      return asJson(fittedModel(state, wanted(), keepOf()))
    },
    view(opening) {
      const filter = remembered
      const { invoker } = opening
      return {
        canOperate: invoker.clientId === 'owner' || invoker.grants.includes('extension:operate'),
        // The controls that start an agent, or send to its chat, are disabled for a viewer that may not.
        canStart: invoker.clientId === 'owner' || invoker.grants.includes('conversation:create'),
        canSend: invoker.clientId === 'owner' || invoker.grants.includes('conversation:operate'),
        filter,
        shown: filter,
        search: '',
        startAll: startAllWords(state.rows, filter),
        // The sidebar shows the row that the door opened on as chosen.
        nav: { selected: filter },
        counts: countsFor(state.rows, filter),
        pickUp: picksUp(state.settings),
        agent: boardAgent(state.settings),
        maxAgents: String(state.settings.maxAgents),
        agentWords: agentWords(state.settings),
        layout,
        drawer: false,
        mode: 'task',
        title: 'Sprint Engine',
        open: '',
        editing: false,
        confirm: false,
        deleting: { id: '', words: '' },
        notice: '',
        archivedMore: '',
        featureDialog: false,
        featureDraft: '',
        featureProject: '',
      }
    },
    actions,
    viewActions,
  })

  return {
    door,
    /** Something on the board changed: every open door draws it. */
    changed(): void {
      void publish()
    },
    /** Resolves once the board's last change is drawn and sent. For tests. */
    async settled(): Promise<void> {
      while (running) await running
      await door.settled()
    },
  }
}
