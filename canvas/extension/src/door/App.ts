// The door: the machine's boards in BuildDog's sidebar, and the board that is
// selected in the editor, which fills the door.
//
// The list lives in the sidebar, newest first, with a row that makes a new
// board and Rename and Delete on each row's menu. The worker sets its rows
// (worker/nav.ts), so that a client lists every machine's boards without
// loading their pages. The door hears what the person does with its own
// machine's rows (`nav.select`, `nav.create`, `nav.menu`), and says which board
// it shows (`nav.select`), so that the sidebar follows it. On a BuildDog that
// has no sidebar for doors, the same rows go at the top of the editor's own
// menu instead, so that a board can still be switched.

import type { ReactNode } from 'react'

import type { ExtensionDoorNavApi, ExtensionMountContext } from '@builddog/extension-sdk'

import type { BoardScene, CanvasSignals } from '../shared/contract'
import type { CanvasBoardSummary } from '../shared/types'
import { MainMenu, React } from '../vendor/excalidraw'
import type { DoorClient } from './client'
import { type BoardSignal, type BoardSignals, Editor } from './Editor'
import { words } from './words'

const h = React.createElement
const { useCallback, useEffect, useMemo, useRef, useState } = React

type Opened = { id: string; scene: BoardScene; epoch: number } | { id: string; error: string }
type Dialog = { kind: 'rename' | 'delete'; board: CanvasBoardSummary } | null

export type AppProps = {
  studio: ExtensionMountContext
  client: DoorClient
  door: string
  onFirstPaint: () => void
}

export function App({ studio, client, door, onFirstPaint }: AppProps) {
  // Absent on a BuildDog whose doors have no sidebar yet.
  const nav: ExtensionDoorNavApi | null = studio.nav ?? null
  const [boards, setBoards] = useState<CanvasBoardSummary[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [opened, setOpened] = useState<Opened | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [theme, setTheme] = useState(studio.theme.colorScheme)
  const selectedRef = useRef(selected)
  selectedRef.current = selected

  // The signals for the open board, handed to the editor without a render.
  const hub = useMemo(() => {
    const listeners = new Set<(signal: BoardSignal) => void>()
    const signals: BoardSignals = {
      listen(listener) {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    }
    const tell = (signal: BoardSignal) => {
      for (const listener of listeners) listener(signal)
    }
    return { signals, tell }
  }, [])

  const select = useCallback(
    (id: string | null) => {
      setSelected(id)
      void nav?.select(id).catch(() => {})
    },
    [nav],
  )

  const createBoard = useCallback(async () => {
    const made = await client.operate('boards.create', {})
    if (!made.ok) {
      setListError(words.listDidNotLoad(made.message))
      return
    }
    setBoards((list) => [made.value.board, ...(list ?? []).filter((board) => board.id !== made.value.board.id)])
    select(made.value.board.id)
  }, [client, select])

  /** Ask for the list again, and keep a board selected: the one asked for, the one that was, or the newest. */
  const refresh = useCallback(
    async (prefer?: string) => {
      const answer = await client.read('boards.list', {})
      if (!answer.ok) {
        setListError(words.listDidNotLoad(answer.message))
        onFirstPaint()
        return
      }
      setListError(null)
      const list = answer.value.boards
      if (list.length === 0) {
        // One Canvas with nothing on it is still a place to draw: a first board
        // is made rather than showing an empty door.
        await createBoard()
        return
      }
      setBoards(list)
      const current = prefer ?? selectedRef.current
      const newest = list[0] as CanvasBoardSummary
      const keep = current && list.some((board) => board.id === current) ? current : newest.id
      if (keep !== selectedRef.current) select(keep)
    },
    [client, createBoard, onFirstPaint, select],
  )

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Open the selected board. The editor is keyed by the board, so switching
  // unmounts the last one, which flushes its last change and lets it go.
  useEffect(() => {
    if (!selected) return
    let stale = false
    void (async () => {
      const answer = await client.read('board.open', { id: selected, door })
      const scene = answer.ok ? await client.receive(answer.value) : answer
      if (stale) return
      if (scene.ok) setOpened({ id: selected, scene: scene.value, epoch: Date.now() })
      else setOpened({ id: selected, error: words.didNotOpen(scene.message) })
      onFirstPaint()
    })()
    return () => {
      stale = true
    }
  }, [client, door, onFirstPaint, selected])

  // The worker's signals.
  useEffect(() => {
    const pushes = studio.on('push', ({ topic, payload }) => {
      if (topic === 'boards.changed') void refresh()
      else if (topic === 'board.show') {
        const { id } = payload as CanvasSignals['board.show']
        void refresh(id)
      } else if (topic === 'board.changed') {
        hub.tell({ topic, payload: payload as CanvasSignals['board.changed'] })
      } else if (topic === 'board.presence') {
        hub.tell({ topic, payload: payload as CanvasSignals['board.presence'] })
      }
    })
    const themes = studio.on('theme', (next) => setTheme(next.colorScheme))
    return () => {
      pushes.dispose()
      themes.dispose()
    }
  }, [hub, refresh, studio])

  // A row's menu for a board that the list does not hold yet. When the person
  // chooses Rename or Delete on a board of a machine whose page is not drawn,
  // the page is drawn for it and hears the menu before its list has loaded.
  // The menu waits for the next list, which opens its dialog when it holds the
  // board, and drops it when it does not.
  const heldMenu = useRef<{ id: string; action: string } | null>(null)

  const onMenu = useCallback(
    (id: string, action: string) => {
      const board = boards?.find((row) => row.id === id)
      if (!board) {
        heldMenu.current = { id, action }
        return
      }
      if (action === 'rename' || action === 'delete') setDialog({ kind: action, board })
    },
    [boards],
  )

  useEffect(() => {
    const held = heldMenu.current
    if (!boards || !held) return
    heldMenu.current = null
    const board = boards.find((row) => row.id === held.id)
    if (board && (held.action === 'rename' || held.action === 'delete')) setDialog({ kind: held.action, board })
  }, [boards])

  // The sidebar.
  useEffect(() => {
    if (!nav) return
    const subscriptions = [
      studio.on('nav.select', ({ id }) => select(id)),
      studio.on('nav.create', () => void createBoard()),
      studio.on('nav.menu', ({ id, action }) => onMenu(id, action)),
    ]
    return () => {
      for (const subscription of subscriptions) subscription.dispose()
    }
  }, [createBoard, nav, onMenu, select, studio])

  const onGone = useCallback(() => void refresh(), [refresh])

  const current = boards?.find((board) => board.id === selected) ?? null

  // Without a sidebar, the rows go in the editor's menu.
  const menu: ReactNode =
    nav || !boards
      ? null
      : h(
          React.Fragment,
          null,
          h(MainMenu.Item, { onSelect: () => void createBoard(), children: words.newBoard }),
          current ? h(MainMenu.Item, { onSelect: () => onMenu(current.id, 'rename'), children: words.rename }) : null,
          current ? h(MainMenu.Item, { onSelect: () => onMenu(current.id, 'delete'), children: words.delete }) : null,
          h(MainMenu.Separator, null),
          ...boards
            .filter((board) => board.id !== selected)
            .slice(0, 12)
            .map((board) => h(MainMenu.Item, { key: board.id, onSelect: () => select(board.id), children: board.name })),
        )

  let body: ReactNode = null
  if (listError && !opened) body = h('div', { className: 'cv-note' }, listError)
  else if (opened && 'error' in opened) body = h('div', { className: 'cv-note' }, opened.error)
  else if (opened && opened.id === selected) {
    body = h(
      'div',
      { className: 'cv-editor' },
      h(Editor, {
        key: `${opened.id}:${opened.epoch}`,
        client,
        door,
        scene: opened.scene,
        name: current?.name ?? opened.scene.board.name,
        theme,
        signals: hub.signals,
        menu,
        onGone,
      }),
    )
  }

  return h(
    'div',
    { className: 'cv' },
    body,
    dialog
      ? h(dialog.kind === 'rename' ? RenameDialog : DeleteDialog, {
          board: dialog.board,
          client,
          onClose: () => setDialog(null),
          onDone: () => {
            setDialog(null)
            void refresh()
          },
        })
      : null,
  )
}

type DialogProps = {
  board: CanvasBoardSummary
  client: DoorClient
  onClose: () => void
  onDone: () => void
}

/** Escape closes a dialog, and a click on the scrim around it does too. */
function Scrim({ onClose, children }: { onClose: () => void; children?: ReactNode }) {
  return h(
    'div',
    {
      className: 'cv-scrim',
      onMouseDown: (event: { target: unknown; currentTarget: unknown }) => {
        if (event.target === event.currentTarget) onClose()
      },
      onKeyDown: (event: { key: string }) => {
        if (event.key === 'Escape') onClose()
      },
    },
    children,
  )
}

function RenameDialog({ board, client, onClose, onDone }: DialogProps) {
  const [name, setName] = useState(board.name)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed || trimmed === board.name) {
      onClose()
      return
    }
    setBusy(true)
    const answer = await client.operate('boards.rename', { id: board.id, name: trimmed })
    setBusy(false)
    if (answer.ok) onDone()
    else setError(answer.message)
  }
  return h(
    Scrim,
    { onClose },
    // Not a form: the door's frame may not submit one, so a submit event never
    // fires there. Enter in the field and the button call `submit` themselves.
    h(
      'div',
      { className: 'cv-dialog', role: 'dialog', 'aria-label': words.rename },
      h('input', {
        className: 'cv-field',
        value: name,
        autoFocus: true,
        maxLength: 80,
        'aria-label': words.rename,
        onFocus: (event: { currentTarget: HTMLInputElement }) => event.currentTarget.select(),
        onChange: (event: { currentTarget: HTMLInputElement }) => setName(event.currentTarget.value),
        onKeyDown: (event: { key: string; nativeEvent: KeyboardEvent; preventDefault(): void }) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!busy) void submit()
        },
      }),
      error ? h('p', { className: 'cv-error' }, error) : null,
      h(
        'div',
        { className: 'cv-buttons' },
        h('button', { type: 'button', className: 'cv-button', onClick: onClose }, words.cancel),
        h(
          'button',
          { type: 'button', className: 'cv-button', 'data-kind': 'primary', disabled: busy, onClick: () => void submit() },
          words.rename,
        ),
      ),
    ),
  )
}

function DeleteDialog({ board, client, onClose, onDone }: DialogProps) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    setBusy(true)
    const answer = await client.operate('boards.delete', { id: board.id })
    setBusy(false)
    if (answer.ok) onDone()
    else setError(answer.message)
  }
  return h(
    Scrim,
    { onClose },
    h(
      'div',
      { className: 'cv-dialog', role: 'alertdialog', 'aria-label': words.delete },
      h('p', null, words.deleteQuestion(board.name)),
      error ? h('p', { className: 'cv-error' }, error) : null,
      h(
        'div',
        { className: 'cv-buttons' },
        h('button', { type: 'button', className: 'cv-button', onClick: onClose, autoFocus: true }, words.cancel),
        h(
          'button',
          { type: 'button', className: 'cv-button', 'data-kind': 'danger', disabled: busy, onClick: () => void confirm() },
          words.delete,
        ),
      ),
    ),
  )
}
