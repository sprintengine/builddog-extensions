// Adding a design system to a project is one action: the person picks the
// project and presses a starting point, and the worker writes
// `<project>/design-system/`. A project that already has one is asked about
// first, because replacing it deletes the copy that is there.

import type { BundleView, ProjectRow } from '../contract'
// biome-ignore lint/correctness/noUnusedImports: classic JSX compiles to h() and Fragment, which the linter does not count as uses.
import { h, useState } from './h'
import { Preview } from './Preview'
import { type Mode, type StartChoice, cardCss, cardMarkup, previewCss } from './state'
import { words } from './words'

export function AddScreen({
  projects,
  targets,
  target,
  onTarget,
  choices,
  views,
  mode,
  busy,
  error,
  onAdd,
}: {
  /** Every project that BuildDog knows. */
  projects: readonly ProjectRow[]
  /** The projects that a system can be added to. */
  targets: readonly ProjectRow[]
  target: ProjectRow | null
  onTarget: (root: string) => void
  choices: readonly StartChoice[]
  /** The views read so far, by the system's folder, and the example under `example`, for the cards. */
  views: Readonly<Record<string, BundleView>>
  mode: Mode
  /** The key of the starting point being added, while it is. */
  busy: string | null
  error: string | null
  onAdd: (choice: StartChoice, replace: boolean) => void
}) {
  const [confirming, setConfirming] = useState<StartChoice | null>(null)

  if (!target) {
    return (
      <div className="dz-state">
        <p className="dz-state-body">{projects.length === 0 ? words.noProjectsYet : words.noProjectToAddTo}</p>
      </div>
    )
  }

  const choose = (choice: StartChoice) => {
    if (target.system) setConfirming(choice)
    else onAdd(choice, false)
  }

  return (
    <div className="dz-scroll">
      {confirming ? (
        <div className="dz-confirm" role="alertdialog" aria-label={words.replaceTheSystemIn(target.name)}>
          <div className="dz-confirm-text">
            <p className="dz-confirm-title">{words.replaceTheSystemIn(target.name)}</p>
            <p className="dz-confirm-body">{words.replaceBody}</p>
          </div>
          <button
            type="button"
            className="se-button se-button--primary"
            onClick={() => {
              setConfirming(null)
              onAdd(confirming, true)
            }}
          >
            {words.replace}
          </button>
          <button type="button" className="se-button" onClick={() => setConfirming(null)}>
            {words.cancel}
          </button>
        </div>
      ) : null}
      {error ? (
        <p className="dz-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dz-add">
        <div className="dz-target">
          <span>{target.system ? words.replaceIn : words.addTo}</span>
          <select
            className="se-input"
            value={target.root}
            disabled={busy !== null}
            onChange={(event) => {
              setConfirming(null)
              onTarget((event.currentTarget as HTMLSelectElement).value)
            }}
          >
            {targets.map((project) => (
              <option key={project.root} value={project.root}>
                {project.name}
              </option>
            ))}
          </select>
        </div>
        <p className="dz-confirm-body">{words.commitItForAgents}</p>
        <div className="dz-cards">
          {choices.map((choice) => (
            <StartCard
              key={choice.key}
              choice={choice}
              view={cardView(choice, views)}
              mode={mode}
              busy={busy === choice.key}
              disabled={busy !== null}
              onChoose={() => choose(choice)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

function cardView(choice: StartChoice, views: Readonly<Record<string, BundleView>>): BundleView | null {
  if (choice.from.kind === 'example') return views.example ?? null
  if (choice.from.kind === 'system') return views[choice.from.path] ?? null
  return null
}

/**
 * One starting point. A system that has been read is drawn as a live specimen
 * of itself, which names it in its own face; any other card names it plainly.
 */
function StartCard({
  choice,
  view,
  mode,
  busy,
  disabled,
  onChoose,
}: {
  choice: StartChoice
  view: BundleView | null
  mode: Mode
  busy: boolean
  disabled: boolean
  onChoose: () => void
}) {
  return (
    <button
      type="button"
      className="dz-card"
      disabled={disabled}
      aria-label={
        choice.from.kind === 'empty'
          ? words.startFromEmpty
          : choice.project
            ? words.startFromIn(choice.name, choice.project)
            : words.startFrom(choice.name)
      }
      onClick={onChoose}
    >
      {view ? (
        <Preview
          css={previewCss(view.specimen.tokensCss, [], cardCss(view))}
          html={cardMarkup(view, mode)}
          mode={mode}
          className="dz-card-stage"
        />
      ) : (
        <span className="dz-card-plain">{choice.name}</span>
      )}
      {choice.project ? <span className="dz-card-name">{choice.project}</span> : null}
      {busy ? (
        <span className="dz-card-busy" role="status">
          {words.adding}
        </span>
      ) : null}
    </button>
  )
}
