// The live editor on one board, and everything about keeping it in step with
// the worker. Ported from the editor that BuildDog's own Canvas pane had, with
// one change of shape: the worker no longer pushes whole scenes. It signals
// that a board moved, and the door asks for what changed since the revision
// that it holds. Commits carry only the elements that the worker does not
// hold as they are on screen. Both are what keep a large board inside the
// frame's message limits.
//
// The two directions, and why each is shaped the way it is:
//
//   person to worker  `onChange` fires on every pointer move, so it is
//                     debounced, and an element whose version the worker
//                     already holds is not sent at all. Without that, every
//                     change that the worker sent would bounce straight back.
//
//   worker to editor  A change is RECONCILED against what is on screen, which
//                     is what keeps the person's in-flight edits.
//                     `captureUpdate: NEVER` keeps it off the undo stack: the
//                     person's undo must never undo an agent's work, and must
//                     never redo it away either. It is not restored first:
//                     `restoreElements(remote, local)` would bump the version
//                     of any remote element that the local copy is ahead of,
//                     which would let a stale change overwrite the shape under
//                     the person's hand.
//
// The gesture rule is the reason that changes are held: applying one while the
// person is dragging replaces the element under their pointer, so a change
// that lands mid-gesture waits for the pointer to come up.

import type { RemoteExcalidrawElement } from '@excalidraw/excalidraw/data/reconcile'
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import type {
  AppState,
  BinaryFileData,
  BinaryFiles,
  Collaborator,
  ExcalidrawImperativeAPI,
  SocketId,
} from '@excalidraw/excalidraw/types'
import type { ReactNode } from 'react'

import type { BoardChanges, BoardCommit, BoardScene, CanvasSignals } from '../shared/contract'
import { CANVAS_DEFAULT_BACKGROUND, reduceAppState } from '../shared/scene-file'
import type { CanvasElement } from '../shared/types'
import { CaptureUpdateAction, Excalidraw, isElementLink, MainMenu, React, reconcileElements } from '../vendor/excalidraw'
import type { DoorClient } from './client'
import {
  CANVAS_COMMIT_DEBOUNCE_MS,
  CANVAS_PUSH_RETRY_MS,
  canApplyBufferedPush,
  canvasCommitOutcome,
  canvasFilesToAdd,
  claimHeld,
  elementsToCommit,
  filesToCommit,
  type HeldVersions,
  noteHeld,
  releaseClaim,
  shouldApplyCanvasPush,
  shouldNoteHumanInput,
} from './sync'
import { words } from './words'

const h = React.createElement
const { useCallback, useEffect, useMemo, useRef, useState } = React

/** How long the door waits before it tries a commit again that did not land. */
const COMMIT_RETRY_MS = 3_000

// The one collaborator slot that an agent occupies. A stable id, so a second
// signal replaces the first rather than stacking two ghosts on the board.
const AGENT_COLLABORATOR_ID = 'builddog-agent' as SocketId

// The editor's chrome that the door keeps. Everything left out is a link out of
// BuildDog, a network feature, or something that the worker owns: "open" and
// "save to" (the worker keeps the file), the image export (a frame cannot
// download), and the theme toggle (BuildDog's theme decides).
const UI_OPTIONS = {
  // 0 keeps the right sidebar undocked at every width.
  dockedSidebarBreakpoint: 0,
  canvasActions: {
    loadScene: false,
    saveToActiveFile: false,
    export: false as const,
    saveAsImage: false,
    toggleTheme: false,
  },
} as const

/** The signals that reach an open board. */
export type BoardSignal =
  | { topic: 'board.changed'; payload: CanvasSignals['board.changed'] }
  | { topic: 'board.presence'; payload: CanvasSignals['board.presence'] }

export type BoardSignals = { listen(listener: (signal: BoardSignal) => void): () => void }

export type EditorProps = {
  client: DoorClient
  /** This door's own id, which the worker puts on the signals that its commits cause. */
  door: string
  /** The board as it was opened. Read once, at mount. */
  scene: BoardScene
  name: string
  theme: 'light' | 'dark'
  signals: BoardSignals
  /** The board's rows at the top of the editor's menu, when BuildDog has no sidebar for them. */
  menu: ReactNode
  /** The board was deleted under the door. */
  onGone: () => void
}

type Presence = CanvasSignals['board.presence']

export function Editor(props: EditorProps) {
  const { client, door, scene, signals, onGone } = props
  const id = scene.board.id
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null)
  apiRef.current = api
  const [presence, setPresence] = useState<Presence | null>(null)

  // What the door knows the worker holds: the revision that it cites as a
  // merge base, the version of each element, the files that it has, and the
  // board's background and grid.
  const revisionRef = useRef(scene.revision)
  const heldRef = useRef<HeldVersions>(null as unknown as HeldVersions)
  if (heldRef.current === null) {
    heldRef.current = new Map()
    noteHeld(heldRef.current, scene.elements)
  }
  const sentFilesRef = useRef(new Set(Object.keys(scene.files)))
  const appStateRef = useRef(JSON.stringify(reduceAppState(scene.appState)))

  // One call at a time, commits and fetches alike, so that each one starts
  // from where the last one left the revision.
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const serial = useCallback((task: () => Promise<void>) => {
    const next = queueRef.current.then(task, task)
    queueRef.current = next.catch(() => {})
    return next
  }, [])

  // A change that the worker has and the door has not applied, because the
  // person was mid-gesture. Only a flag: the change itself is fetched when it
  // can go in, because each fetch is relative to the revision on screen.
  const wantedRef = useRef(false)
  const bufferedAtRef = useRef<number | null>(null)
  const retryRef = useRef<number | null>(null)
  const commitTimerRef = useRef<number | null>(null)
  const humanInputAtRef = useRef<number | null>(null)
  const goneRef = useRef(false)

  const canApplyNow = useCallback((editor: ExcalidrawImperativeAPI) => {
    const now = Date.now()
    return canApplyBufferedPush({
      busy: editor.getAppState(),
      bufferedAt: bufferedAtRef.current ?? now,
      now,
    })
  }, [])

  const applyChanges = useCallback((editor: ExcalidrawImperativeAPI, changes: BoardChanges) => {
    if (!shouldApplyCanvasPush(changes.revision, revisionRef.current)) return
    // Noted BEFORE the reconcile, because the reconcile changes these very
    // objects. See `noteHeld`.
    noteHeld(heldRef.current, changes.elements)
    const wasEmpty = editor.getSceneElements().length === 0
    const reconciled = reconcileElements(
      editor.getSceneElementsIncludingDeleted(),
      changes.elements as unknown as readonly RemoteExcalidrawElement[],
      editor.getAppState(),
    )
    // Files first: an element that names an image that the editor does not
    // hold paints as a broken box until the file lands.
    const files = canvasFilesToAdd(changes.files, editor.getFiles())
    if (files.length > 0) editor.addFiles(files as BinaryFileData[])
    for (const fileId of Object.keys(changes.files)) sentFilesRef.current.add(fileId)
    const boardState = reduceAppState(changes.appState)
    const boardJson = JSON.stringify(boardState)
    const onScreen = JSON.stringify(reduceAppState(editor.getAppState() as unknown as Record<string, unknown>))
    appStateRef.current = boardJson
    editor.updateScene({
      elements: reconciled,
      ...(boardJson === onScreen ? {} : { appState: boardState as Partial<AppState> as AppState }),
      captureUpdate: CaptureUpdateAction.NEVER,
    })
    // An agent's first shapes on an empty board are brought into view, or they
    // can sit under the toolbar where nobody sees them arrive.
    if (wasEmpty && editor.getSceneElements().length > 0) {
      editor.scrollToContent(undefined, { fitToContent: true, animate: true })
    }
    revisionRef.current = changes.revision
    wantedRef.current = false
    bufferedAtRef.current = null
  }, [])

  const stopRetry = useCallback(() => {
    if (retryRef.current === null) return
    window.clearInterval(retryRef.current)
    retryRef.current = null
  }, [])

  const flushHeldRef = useRef<() => void>(() => {})

  const hold = useCallback(() => {
    wantedRef.current = true
    if (bufferedAtRef.current === null) bufferedAtRef.current = Date.now()
    if (retryRef.current === null) {
      retryRef.current = window.setInterval(() => flushHeldRef.current(), CANVAS_PUSH_RETRY_MS)
    }
  }, [])

  /** Fetch what changed since the revision on screen, and apply it unless the person is holding the board. */
  const pull = useCallback(
    () =>
      serial(async () => {
        const editor = apiRef.current
        if (goneRef.current) return
        if (!editor || !canApplyNow(editor)) {
          hold()
          return
        }
        const answer = await client.read('board.changes', {
          id,
          since: revisionRef.current,
          knownFiles: Object.keys(editor.getFiles()),
        })
        const changes = answer.ok ? await client.receive(answer.value) : answer
        if (goneRef.current || apiRef.current !== editor) return
        if (!changes.ok) {
          if (changes.code === 'not_found') onGone()
          else hold()
          return
        }
        // The person may have started a gesture while this was on its way. What
        // was fetched is dropped, and fetched again when they let go.
        if (!canApplyNow(editor)) {
          hold()
          return
        }
        applyChanges(editor, changes.value)
      }),
    [applyChanges, canApplyNow, client, hold, id, onGone, serial],
  )

  const flushHeld = useCallback(() => {
    if (!wantedRef.current || goneRef.current) {
      stopRetry()
      return
    }
    const editor = apiRef.current
    if (!editor || !canApplyNow(editor)) return
    stopRetry()
    void pull()
  }, [canApplyNow, pull, stopRetry])
  flushHeldRef.current = flushHeld

  const scheduleCommitRef = useRef<(ms: number) => void>(() => {})

  /** Send what the worker does not hold. `final` is the last commit of an editor that is going away. */
  const commitFrom = useCallback(
    (editor: ExcalidrawImperativeAPI, final: boolean) =>
      serial(async () => {
        if (goneRef.current && !final) return
        const elements = editor.getSceneElementsIncludingDeleted() as unknown as CanvasElement[]
        const held = heldRef.current
        const dirty = elementsToCommit(elements, held)
        const appState = reduceAppState(editor.getAppState() as unknown as Record<string, unknown>)
        const appJson = JSON.stringify(appState)
        if (dirty.length === 0 && appJson === appStateRef.current) return
        const files = filesToCommit(dirty, editor.getFiles(), sentFilesRef.current)
        // Claimed before the round trip, so that a change arriving while this is
        // in flight compares against what is being sent.
        const before = claimHeld(held, dirty)
        const previousApp = appStateRef.current
        appStateRef.current = appJson
        const commit: BoardCommit = { id, door, baseRevision: revisionRef.current, elements: dirty, appState, files }
        const sendable = await client.send(commit)
        const answer = sendable.ok ? await client.operate('board.commit', sendable.value) : sendable
        const reply = answer.ok ? await client.receive(answer.value) : answer
        if (!reply.ok) {
          releaseClaim(held, dirty, before)
          if (appStateRef.current === appJson) appStateRef.current = previousApp
          if (reply.code === 'not_found') onGone()
          else if (!final) scheduleCommitRef.current(COMMIT_RETRY_MS)
          return
        }
        for (const fileId of Object.keys(files)) sentFilesRef.current.add(fileId)
        if (final) return
        const outcome = canvasCommitOutcome(reply.value, revisionRef.current)
        if (outcome.kind === 'stale') return
        if (outcome.kind === 'accepted') {
          revisionRef.current = outcome.revision
          return
        }
        // The board holds elements that the door does not: an agent got there
        // first. They go in as any change from the worker does, which waits for
        // the person to let go. A change that cannot go in now is fetched again
        // later, from the revision that the door still cites.
        if (apiRef.current === editor && canApplyNow(editor)) {
          applyChanges(editor, {
            revision: reply.value.revision,
            elements: reply.value.elements ?? [],
            files: {},
            appState: JSON.parse(appStateRef.current) as Record<string, unknown>,
          })
        } else hold()
      }),
    [applyChanges, canApplyNow, client, door, hold, id, onGone, serial],
  )

  const cancelCommitTimer = useCallback(() => {
    if (commitTimerRef.current === null) return
    window.clearTimeout(commitTimerRef.current)
    commitTimerRef.current = null
  }, [])

  const flushCommit = useCallback(() => {
    cancelCommitTimer()
    const editor = apiRef.current
    if (editor) void commitFrom(editor, false)
  }, [cancelCommitTimer, commitFrom])

  scheduleCommitRef.current = (ms: number) => {
    cancelCommitTimer()
    if (goneRef.current) return
    commitTimerRef.current = window.setTimeout(flushCommit, ms)
  }

  const onChange = useCallback(() => {
    // Never `updateScene` from inside `onChange`: the editor is mid-update. A
    // held change is let out on the next task instead, which is also where a
    // gesture that ended without a pointer-up (a key-driven one) is noticed.
    if (wantedRef.current) window.setTimeout(() => flushHeldRef.current(), 0)
    scheduleCommitRef.current(CANVAS_COMMIT_DEBOUNCE_MS)
  }, [])

  // Signals from the worker, heard from the moment this exists rather than when
  // the editor arrives: a change in between is held and fetched once there is
  // an editor to apply it to.
  useEffect(
    () =>
      signals.listen((signal) => {
        if (signal.payload.id !== id) return
        if (signal.topic === 'board.changed') {
          // This door's own commit: its reply has already said what changed.
          if (signal.payload.door === door) return
          if (!shouldApplyCanvasPush(signal.payload.revision, revisionRef.current)) return
          void pull()
          return
        }
        setPresence(signal.payload.controller === 'agent' ? signal.payload : null)
      }),
    [door, id, pull, signals],
  )

  useEffect(() => {
    if (api && wantedRef.current) flushHeld()
  }, [api, flushHeld])

  // The worker sets no timers, so an agent's presence says how long it lasts
  // and the door lets it go.
  useEffect(() => {
    if (!presence) return
    const timer = window.setTimeout(() => setPresence(null), presence.lingerMs)
    return () => window.clearTimeout(timer)
  }, [presence])

  // An agent's presence, drawn the way a collaborator is: their selection is
  // outlined and their cursor is shown. A fresh Map every time, because the
  // editor holds the one it is given.
  useEffect(() => {
    if (!api) return
    const collaborators = new Map<SocketId, Collaborator>()
    if (presence) {
      collaborators.set(AGENT_COLLABORATOR_ID, {
        username: presence.agentName ?? words.agent,
        selectedElementIds: Object.fromEntries((presence.selectedElementIds ?? []).map((element) => [element, true])),
        ...(presence.pointer ? { pointer: { x: presence.pointer.x, y: presence.pointer.y, tool: 'pointer' } } : {}),
      })
    }
    api.updateScene({ collaborators, captureUpdate: CaptureUpdateAction.NEVER })
  }, [api, presence])

  // Flush on the ways that a door stops being looked at, so that the last
  // 400 ms of drawing is not lost.
  useEffect(() => {
    const flush = () => flushCommit()
    window.addEventListener('beforeunload', flush)
    window.addEventListener('blur', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      window.removeEventListener('blur', flush)
    }
  }, [flushCommit])

  // Teardown: stop the timers, make the last commit by hand, and tell the
  // worker that this door has let the board go.
  useEffect(() => {
    goneRef.current = false
    return () => {
      goneRef.current = true
      cancelCommitTimer()
      stopRetry()
      const editor = apiRef.current
      apiRef.current = null
      const last = editor ? commitFrom(editor, true) : Promise.resolve()
      void last.then(() => client.read('board.close', { id, door }))
    }
  }, [cancelCommitTimer, client, commitFrom, door, id, stopRetry])

  const noteHumanInput = useCallback(() => {
    const now = Date.now()
    if (!shouldNoteHumanInput(now, humanInputAtRef.current)) return
    humanInputAtRef.current = now
    setPresence(null)
    void client.read('board.touch', { id, door })
  }, [client, door, id])

  const initialData = useMemo(() => {
    const persisted = reduceAppState(scene.appState)
    return {
      elements: scene.elements as unknown as readonly OrderedExcalidrawElement[],
      appState: {
        ...persisted,
        // The board's own background, which is a LIGHT colour even in a dark
        // theme: the editor draws dark mode by inverting the canvas.
        viewBackgroundColor: persisted.viewBackgroundColor || CANVAS_DEFAULT_BACKGROUND,
      },
      files: scene.files as unknown as BinaryFiles,
      // A board that already has something on it opens showing it.
      scrollToContent: scene.elements.some((element) => !element.isDeleted),
    }
    // Read once: the editor reads `initialData` at construction and ignores every later value.
  }, [scene])

  const renderTopRightUI = useCallback(
    () =>
      presence
        ? h(
            'span',
            { className: 'cv-agent', title: words.anAgentIsDrawing },
            presence.agentName ?? words.agent,
          )
        : null,
    [presence],
  )

  // A link to a shape on this board scrolls to it. A frame cannot open a web
  // page, and the editor's own handling would try to navigate the frame, so
  // every other link does nothing.
  const onLinkOpen = useCallback(
    (element: { link: string | null }, event: CustomEvent<unknown>) => {
      event.preventDefault()
      if (element.link && isElementLink(element.link)) {
        apiRef.current?.scrollToContent(element.link, { fitToContent: true, animate: true })
      }
    },
    [],
  )

  const mainMenu = h(MainMenuOf, null, props.menu)

  return h(
    Excalidraw,
    {
      excalidrawAPI: setApi,
      initialData,
      name: props.name,
      theme: props.theme,
      langCode: 'en',
      aiEnabled: false,
      autoFocus: true,
      handleKeyboardGlobally: false,
      // Nothing on a board is an embeddable here: a link that somebody pasted
      // must not become a live frame inside the door.
      validateEmbeddable: false,
      UIOptions: UI_OPTIONS,
      renderTopRightUI,
      onChange,
      onPointerDown: noteHumanInput,
      onPointerUp: flushHeld,
      onLinkOpen,
    },
    mainMenu,
  )
}


/** The editor's menu: the board's own rows when there are any, then the editor's. */
function MainMenuOf({ children }: { children?: ReactNode }) {
  return h(
    MainMenu,
    null,
    children,
    children ? h(MainMenu.Separator, null) : null,
    h(MainMenu.DefaultItems.SearchMenu, null),
    h(MainMenu.DefaultItems.ChangeCanvasBackground, null),
    h(MainMenu.DefaultItems.ClearCanvas, null),
  )
}
