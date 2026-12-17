// The Design door: the canvas for the selected design system, and the screen
// that adds a system to a project. The projects that hold a system are listed
// in BuildDog's sidebar (`studio.nav`), with a row at the top that adds one.
// The worker does every read and write; the door draws and remembers where
// the person is looking.

import type { ExtensionMountContext } from '@builddog/extension-sdk'
import type { BundleReadResult, BundleView, DesignMethods, ListResult } from '../contract'
import { newEntryKeys } from '../new-entries'
import { AddScreen } from './AddScreen'
import { Canvas } from './Canvas'
// biome-ignore lint/correctness/noUnusedImports: classic JSX compiles to h() and Fragment, which the linter does not count as uses.
import { type ComponentChildren, Fragment, h, useCallback, useEffect, useMemo, useRef, useState } from './h'
import { designNav, listenToNav } from './nav'
import {
  type Mode,
  type RailEntry,
  type StartChoice,
  type TabId,
  addTargets,
  defaultTarget,
  failureHint,
  failureLine,
  failureTitle,
  keepSelection,
  railEntries,
  seenAtForVisit,
  startChoices,
} from './state'
import { words } from './words'

type Answer<T> = { ok: true; result: T } | { ok: false; code: string; message: string }

/** A refused call reads as a folder that could not be read, with the refusal as its message. */
function readOf(answer: Answer<BundleReadResult>, path: string): BundleReadResult {
  if (answer.ok) return answer.result
  return { ok: false, reason: 'unreadable', path, message: answer.message }
}

export function App({
  studio,
  onFirstPaint,
}: {
  studio: ExtensionMountContext
  /** Called once, after the door has drawn its first real content. */
  onFirstPaint: () => void
}) {
  const methods = useMemo(() => studio.methods<DesignMethods>(), [studio])
  const [mode, setMode] = useState<Mode>(studio.theme.colorScheme === 'dark' ? 'dark' : 'light')
  const [list, setList] = useState<ListResult | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [reads, setReads] = useState<Record<string, BundleReadResult>>({})
  const [example, setExample] = useState<BundleView | null>(null)
  const [seen, setSeen] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [addRoot, setAddRoot] = useState<string | null>(null)
  const [tab, setTab] = useState<TabId | null>(null)
  const [pages, setPages] = useState<Partial<Record<TabId, number>>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [reloading, setReloading] = useState(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const theme = studio.on('theme', (next) => setMode(next.colorScheme === 'dark' ? 'dark' : 'light'))
    return () => {
      mounted.current = false
      theme.dispose()
    }
  }, [studio])

  // ── The list ──────────────────────────────────────────────────────────────

  const loadList = useCallback(async (): Promise<ListResult | null> => {
    const answer = await methods.read('systems.list', {})
    if (!mounted.current) return null
    if (!answer.ok) {
      setListError(answer.message)
      return null
    }
    setListError(null)
    setList(answer.result)
    return answer.result
  }, [methods])

  useEffect(() => {
    void (async () => {
      const [, seenAnswer] = await Promise.all([loadList(), methods.read('systems.seen', {})])
      if (!mounted.current) return
      if (seenAnswer.ok) setSeen(seenAnswer.result.seen)
    })()
  }, [loadList, methods])

  const painted = useRef(false)
  useEffect(() => {
    if (painted.current || (list === null && listError === null)) return
    painted.current = true
    requestAnimationFrame(() => onFirstPaint())
  }, [list, listError, onFirstPaint])

  const readFailures = useMemo(() => {
    const out: Record<string, NonNullable<RailEntry['failure']>['reason']> = {}
    for (const [path, read] of Object.entries(reads)) if (!read.ok) out[path] = read.reason
    return out
  }, [reads])
  const entries = useMemo(() => railEntries(list?.projects ?? [], readFailures), [list, readFailures])

  useEffect(() => {
    if (adding) return
    const next = keepSelection(entries, selected)
    if (next !== selected) setSelected(next)
  }, [entries, selected, adding])

  // ── Reading systems ───────────────────────────────────────────────────────
  //
  // One read at a time. The selected system goes to the front of the queue,
  // and the rest follow, so that the sidebar can count what is new in each and the
  // add screen can draw each one as a card.

  const queue = useRef<string[]>([])
  const requested = useRef(new Set<string>())
  const pumping = useRef(false)

  const pump = useCallback(async () => {
    if (pumping.current) return
    pumping.current = true
    try {
      while (queue.current.length > 0 && mounted.current) {
        const path = queue.current.shift() as string
        const answer = await methods.read('systems.read', { path })
        if (!mounted.current) return
        setReads((previous) => ({ ...previous, [path]: readOf(answer, path) }))
      }
    } finally {
      pumping.current = false
    }
  }, [methods])

  const enqueue = useCallback(
    (path: string, front: boolean) => {
      if (requested.current.has(path)) {
        if (!front) return
        const at = queue.current.indexOf(path)
        if (at <= 0) return
        queue.current.splice(at, 1)
        queue.current.unshift(path)
        return
      }
      requested.current.add(path)
      if (front) queue.current.unshift(path)
      else queue.current.push(path)
      void pump()
    },
    [pump],
  )

  useEffect(() => {
    if (selected) enqueue(selected, true)
    for (const entry of entries) if (!entry.system.failure) enqueue(entry.id, false)
  }, [entries, selected, enqueue])

  const reload = useCallback(async () => {
    setReloading(true)
    try {
      const fresh = await loadList()
      if (!fresh || !mounted.current) return
      requested.current.clear()
      queue.current = []
      setReads({})
    } finally {
      if (mounted.current) setReloading(false)
    }
  }, [loadList])

  // ── "New since you last looked" ───────────────────────────────────────────

  const captured = useRef(new Map<string, string | null>())
  const selectedRead = selected ? reads[selected] : undefined
  const selectedView = selectedRead?.ok ? selectedRead.view : null

  const newEntries = useMemo(() => {
    if (!selected || !selectedView) return undefined
    return newEntryKeys({
      addedAt: selectedView.addedAt,
      seenAt: seenAtForVisit(captured.current, seen, selected, true),
      now: new Date(),
    })
  }, [selected, selectedView, seen])

  const newCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    const now = new Date()
    for (const entry of entries) {
      const read = reads[entry.id]
      if (!read?.ok) continue
      const marked = newEntryKeys({
        addedAt: read.view.addedAt,
        seenAt: seenAtForVisit(captured.current, seen, entry.id, false),
        now,
      })
      if (marked.size > 0) counts[entry.id] = marked.size
    }
    return counts
  }, [entries, reads, seen])

  // Record the visit after the render that drew the markers, so the person sees
  // what arrived and the next visit is quiet.
  const hasView = selectedView !== null
  useEffect(() => {
    if (!selected || !hasView) return
    void methods.operate('systems.markSeen', { path: selected }).then((answer) => {
      if (answer.ok && mounted.current) setSeen((previous) => ({ ...previous, [selected]: answer.result.seenAt }))
    })
  }, [selected, hasView, methods])

  // ── Selecting, adding, replacing and removing ─────────────────────────────

  const select = useCallback((id: string) => {
    setAdding(false)
    setError(null)
    setConfirmRemove(false)
    setSelected(id)
    setTab(null)
    setPages({})
  }, [])

  const openAdd = useCallback(
    (root: string | null) => {
      setAdding(true)
      setAddRoot(root)
      setError(null)
      setConfirmRemove(false)
      // The list may be older than a project opened since, so it is read again.
      void loadList()
      if (!example) {
        void methods.read('systems.example', {}).then((answer) => {
          if (mounted.current && answer.ok && answer.result.ok) setExample(answer.result.view)
        })
      }
    },
    [example, loadList, methods],
  )

  const projects = list?.projects ?? []
  const targets = useMemo(() => addTargets(projects), [projects])
  const targetRoot = defaultTarget(targets, addRoot)
  const target = targets.find((project) => project.root === targetRoot) ?? null
  const choices = useMemo(() => startChoices(entries, target), [entries, target])
  const cardViews = useMemo(() => {
    const out: Record<string, BundleView> = {}
    for (const [path, read] of Object.entries(reads)) if (read.ok) out[path] = read.view
    if (example) out.example = example
    return out
  }, [reads, example])

  const add = useCallback(
    async (choice: StartChoice, replace: boolean) => {
      if (!target) return
      setBusy(choice.key)
      setError(null)
      try {
        const answer = await methods.operate('systems.add', {
          root: target.root,
          from: choice.from,
          ...(replace ? { replace: true } : {}),
          ...(choice.from.kind === 'empty' ? { name: target.name, summary: words.aNewDesignSystem } : {}),
        })
        if (!mounted.current) return
        if (!answer.ok) return setError(answer.message || words.couldNotAdd)
        if (!answer.result.ok) return setError(answer.result.message || words.couldNotAdd)
        const path = answer.result.path
        // A replaced system is read again rather than drawn from the old copy.
        requested.current.delete(path)
        setReads((previous) => {
          const next = { ...previous }
          delete next[path]
          return next
        })
        captured.current.delete(path)
        await loadList()
        if (!mounted.current) return
        setAdding(false)
        setSelected(path)
        setTab(null)
        setPages({})
      } finally {
        if (mounted.current) setBusy(null)
      }
    },
    [target, methods, loadList],
  )

  const selectedEntry = entries.find((entry) => entry.id === selected) ?? null

  const remove = useCallback(async () => {
    if (!selectedEntry) return
    setConfirmRemove(false)
    setBusy('remove')
    setError(null)
    try {
      const answer = await methods.operate('systems.remove', { root: selectedEntry.project.root })
      if (!mounted.current) return
      if (!answer.ok) return setError(answer.message || words.couldNotRemove)
      if (!answer.result.ok) return setError(answer.result.message || words.couldNotRemove)
      requested.current.delete(selectedEntry.id)
      await loadList()
    } finally {
      if (mounted.current) setBusy(null)
    }
  }, [selectedEntry, methods, loadList])

  // ── The list in the sidebar ───────────────────────────────────────────────

  const nav = studio.nav ?? null
  const listed = useRef(entries)
  listed.current = entries
  useEffect(() => listenToNav(studio, () => listed.current, { select, create: () => openAdd(null) }), [studio, select, openAdd])

  // The rows follow the list, what is new in each system, and the selection; nothing is selected while adding.
  useEffect(() => {
    if (!nav || list === null) return
    void nav.set(designNav(entries, newCounts, adding ? null : selected)).catch((error: unknown) => console.warn('[design] The sidebar refused the list.', error))
  }, [nav, list, entries, newCounts, selected, adding])

  // ── Drawing ───────────────────────────────────────────────────────────────

  return (
    <div className="dz">
      <main className="dz-main">
        {adding ? (
          <AddScreen
            projects={projects}
            targets={targets}
            target={target}
            onTarget={setAddRoot}
            choices={choices}
            views={cardViews}
            mode={mode}
            busy={busy}
            error={error}
            onAdd={(choice, replace) => void add(choice, replace)}
          />
        ) : (
          renderBody()
        )}
      </main>
    </div>
  )

  // These draw parts of the door from its state. They are called as plain
  // functions rather than drawn as components, so that each render keeps the
  // same elements and the previews below them are not drawn again from scratch.
  function renderBody() {
    if (list === null && listError === null) return <State title={words.readingYourDesignSystems} />
    if (list === null) {
      return (
        <State title={words.couldNotListProjects} detail={listError ?? undefined}>
          <button type="button" className="se-button" onClick={() => void loadList()}>
            {words.tryAgain}
          </button>
        </State>
      )
    }
    if (entries.length === 0) {
      return (
        <State title={words.noDesignSystemsYet} body={words.addOneToAProject}>
          <button type="button" className="se-button se-button--primary" onClick={() => openAdd(null)}>
            {words.addADesignSystem}
          </button>
        </State>
      )
    }
    if (!selectedEntry) return <State body={words.selectADesignSystem} />
    return (
      <>
        {renderHeader(selectedEntry, selectedView?.identity.name ?? selectedEntry.project.name)}
        {confirmRemove ? (
          <div className="dz-confirm" role="alertdialog" aria-label={words.removeTheSystemFrom(selectedEntry.project.name)}>
            <div className="dz-confirm-text">
              <p className="dz-confirm-title">{words.removeTheSystemFrom(selectedEntry.project.name)}</p>
              <p className="dz-confirm-body">{words.removeBody}</p>
            </div>
            <button type="button" className="se-button se-button--primary" onClick={() => void remove()}>
              {words.remove}
            </button>
            <button type="button" className="se-button" onClick={() => setConfirmRemove(false)}>
              {words.cancel}
            </button>
          </div>
        ) : null}
        {error ? (
          <p className="dz-error" role="alert">
            {error}
          </p>
        ) : null}
        {renderSystem(selectedEntry)}
      </>
    )
  }

  function renderHeader(entry: RailEntry, name: string) {
    const attached = entry.system.attached
    return (
      <div className="dz-head">
        <h2 className="dz-head-name">{name}</h2>
        <span className="dz-path" title={words.copyPath}>
          <bdi>{entry.system.path}</bdi>
        </span>
        <div className="dz-actions">
          <button type="button" className="se-button" disabled={reloading || busy !== null} onClick={() => void reload()}>
            {reloading ? words.reloading : words.reload}
          </button>
          {attached ? (
            <>
              <button
                type="button"
                className="se-button"
                disabled={busy !== null}
                onClick={() => openAdd(entry.project.root)}
              >
                {words.replace}
              </button>
              <button
                type="button"
                className="se-button"
                disabled={busy !== null}
                onClick={() => {
                  setError(null)
                  setConfirmRemove(true)
                }}
              >
                {busy === 'remove' ? words.removing : words.remove}
              </button>
            </>
          ) : null}
        </div>
      </div>
    )
  }

  function renderSystem(entry: RailEntry) {
    if (entry.failure) {
      const reason = entry.failure.reason
      return (
        <State
          title={failureTitle(reason)}
          body={failureHint(reason) ?? undefined}
          detail={failureLine(reason, entry.system.path)}
        >
          <button type="button" className="se-button" disabled={reloading} onClick={() => void reload()}>
            {words.readItAgain}
          </button>
        </State>
      )
    }
    if (!selectedView) return <State body={words.reading(entry.system.path)} />
    return (
      <Canvas
        view={selectedView}
        mode={mode}
        newEntries={newEntries}
        tab={tab}
        onTab={setTab}
        pages={pages}
        onPage={(id, page) => setPages((current) => ({ ...current, [id]: page }))}
      />
    )
  }
}

function State({
  title,
  body,
  detail,
  children,
}: {
  title?: string
  body?: string
  detail?: string
  children?: ComponentChildren
}) {
  return (
    <div className="dz-state" role="status">
      {title ? <p className="dz-state-title">{title}</p> : null}
      {body ? <p className="dz-state-body">{body}</p> : null}
      {detail ? <p className="dz-state-detail">{detail}</p> : null}
      {children ? <div className="dz-state-actions">{children}</div> : null}
    </div>
  )
}
