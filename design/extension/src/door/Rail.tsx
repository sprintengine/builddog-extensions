// The rail: one row for each project that holds a design system, and the way
// to add one. A row shows the system's own accent as a small rounded square,
// never the round dot that BuildDog keeps for status.

// biome-ignore lint/correctness/noUnusedImports: classic JSX compiles to h() and Fragment, which the linter does not count as uses.
import { h } from './h'
import { type Mode, type RailEntry, railLine, railMatches, railTitle } from './state'
import { words } from './words'

export function Rail({
  entries,
  selectedId,
  adding,
  mode,
  newCounts,
  search,
  onSearch,
  onSelect,
  onAdd,
}: {
  entries: readonly RailEntry[]
  /** The selected row, or null while the add screen holds the selection. */
  selectedId: string | null
  adding: boolean
  mode: Mode
  /** Row id to how many of its entries are new. */
  newCounts: Readonly<Record<string, number>>
  search: string
  onSearch: (value: string) => void
  onSelect: (id: string) => void
  onAdd: () => void
}) {
  const shown = entries.filter((entry) => railMatches(entry, search))

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    if (shown.length === 0) return
    event.preventDefault()
    const index = shown.findIndex((entry) => entry.id === selectedId)
    const step = event.key === 'ArrowDown' ? 1 : -1
    const next = shown[Math.min(shown.length - 1, Math.max(0, index === -1 ? 0 : index + step))]
    if (!next) return
    onSelect(next.id)
    const list = event.currentTarget as HTMLElement
    list.querySelector<HTMLElement>(`[data-row="${CSS.escape(next.id)}"]`)?.focus()
  }

  return (
    <nav className="dz-rail" aria-label={words.designSystems}>
      <div className="dz-rail-head">
        <button type="button" className="dz-new" aria-current={adding ? 'true' : undefined} onClick={onAdd}>
          {words.newDesignSystem}
        </button>
        {entries.length > 1 ? (
          <input
            type="search"
            className="se-input dz-search"
            placeholder={words.searchDesignSystems}
            aria-label={words.searchDesignSystems}
            value={search}
            onInput={(event) => onSearch((event.currentTarget as HTMLInputElement).value)}
          />
        ) : null}
      </div>
      <ul className="dz-rows" onKeyDown={onKeyDown}>
        {shown.map((entry) => {
          const title = railTitle(entry)
          const line = railLine(entry)
          const count = newCounts[entry.id] ?? 0
          const accent = entry.failure ? null : (entry.system.identity?.accent[mode] ?? null)
          return (
            <li key={entry.id}>
              <button
                type="button"
                className="dz-row"
                data-row={entry.id}
                aria-current={!adding && entry.id === selectedId ? 'true' : undefined}
                title={count > 0 ? words.rowWithNew(title, line, count) : `${title}, ${line}`}
                onClick={() => onSelect(entry.id)}
              >
                <span
                  aria-hidden="true"
                  className="dz-chip"
                  data-empty={accent ? undefined : 'true'}
                  style={accent ? { background: accent } : undefined}
                />
                <span className="dz-row-text">
                  <span className="dz-row-title">
                    <span className="dz-row-name">{title}</span>
                    {count > 0 ? <span className="dz-new-mark">{words.newCount(count)}</span> : null}
                  </span>
                  <span className="dz-row-line" data-broken={entry.failure ? 'true' : undefined}>
                    {line}
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {entries.length > 0 && shown.length === 0 ? <p className="dz-rail-note">{words.noDesignSystemsMatch}</p> : null}
    </nav>
  )
}
