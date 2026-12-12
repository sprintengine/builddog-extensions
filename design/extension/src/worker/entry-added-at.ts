// When each entry of a bundle arrived: the fact behind the door's "New" marker.
//
// Nothing is added to the bundle format for this. The date comes from the two
// places where it already exists on disk:
//
//   1. Git, when the bundle sits in a repository. `--diff-filter=A` finds the
//      commit that added a path, and the earliest one wins, so a component
//      that was deleted and restored keeps its first arrival.
//   2. The birth time of the file, when git has no answer. It is weaker,
//      because a copy restamps it, but it is the only answer there is.
//
// An entry with neither has no date, and so no marker. It runs one `git log`
// for each read, never one for each entry. The command only asks git; it
// never changes the repository.

import { execFile } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { join } from 'node:path'

import { type BundleManifest, entryKey } from '../contract'

/** A line of `git log --format=%aI`: strict ISO 8601. */
const ISO_DATE_LINE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:[+-]\d{2}:\d{2}|Z)$/

/** The extension that a group's entries carry when the manifest names them by stem. */
const GROUP_DEFAULT_EXTENSION: Record<string, string> = { patterns: '.html', glyphs: '.svg' }

/**
 * The bundle-relative path of an entry. The manifest names entries as bare
 * stems (`badge`) or as bundle-relative paths (`patterns/sign-in.html`), and
 * both are taken. A component is its folder.
 */
function entryRelativePath(groupKey: string, entry: string): string {
  const trimmed = entry.replace(/^\.?\/+/, '')
  if (trimmed === '') return groupKey
  if (trimmed === groupKey || trimmed.startsWith(`${groupKey}/`)) return trimmed
  return `${groupKey}/${trimmed}`
}

function declaredEntries(manifest: BundleManifest): Array<{ group: string; entry: string }> {
  const out: Array<{ group: string; entry: string }> = []
  for (const [group, value] of Object.entries(manifest.contents)) {
    if (!Array.isArray(value)) continue
    for (const entry of value) {
      if (typeof entry === 'string' && entry.trim() !== '') out.push({ group, entry })
    }
  }
  return out
}

function runGit(cwd: string, args: string[]): Promise<string | null> {
  return new Promise((done) => {
    execFile(
      'git',
      ['-C', cwd, '-c', 'core.quotepath=off', ...args],
      { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 15_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } },
      (error, stdout) => done(error ? null : stdout),
    )
  })
}

/**
 * The earliest add date of each bundle-relative file path, from one `git log`.
 * `--relative` makes git print paths relative to the bundle. Null when the
 * bundle is not in a repository or git cannot answer, so that every entry falls
 * back to its birth time.
 */
async function gitAddDates(bundleDir: string, groups: readonly string[]): Promise<Map<string, number> | null> {
  const stdout = await runGit(bundleDir, [
    'log',
    '--diff-filter=A',
    '--name-only',
    '--relative',
    '--format=%aI',
    // A component that was renamed arrived at its new name.
    '--no-renames',
    '--',
    ...groups,
  ])
  if (stdout === null) return null
  const dates = new Map<string, number>()
  let current: number | null = null
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    if (ISO_DATE_LINE.test(line)) {
      const parsed = Date.parse(line)
      current = Number.isNaN(parsed) ? null : parsed
      continue
    }
    if (current === null) continue
    const existing = dates.get(line)
    if (existing === undefined || current < existing) dates.set(line, current)
  }
  return dates
}

/** The earliest date at a path, under it (a component's folder), or at the same stem with an extension. */
function earliestUnder(dates: Map<string, number>, relativePath: string): number | null {
  let earliest = dates.get(relativePath) ?? null
  for (const [path, when] of dates) {
    if (!path.startsWith(`${relativePath}/`) && !path.startsWith(`${relativePath}.`)) continue
    if (earliest === null || when < earliest) earliest = when
  }
  return earliest
}

/** The birth time of a path, or null when it is gone or the file system keeps none (it reports 0). */
async function birthTime(absolutePath: string): Promise<number | null> {
  try {
    const stats = await stat(absolutePath)
    return stats.birthtimeMs > 0 ? stats.birthtimeMs : null
  } catch {
    return null
  }
}

/** When each entry that the manifest declares arrived, by `entryKey(group, entry)`, as ISO dates. */
export async function resolveAddedAt(bundleDir: string, manifest: BundleManifest): Promise<Record<string, string>> {
  const entries = declaredEntries(manifest)
  if (entries.length === 0) return {}
  const groups = [...new Set(entries.map((entry) => entry.group))]
  const dates = await gitAddDates(bundleDir, groups).catch(() => null)

  const addedAt: Record<string, string> = {}
  for (const { group, entry } of entries) {
    const relativePath = entryRelativePath(group, entry)
    // For each entry, not for the bundle: a bundle in a repository may hold a
    // component that was never committed, and that one falls back on its own.
    const extension = GROUP_DEFAULT_EXTENSION[group]
    const when =
      (dates ? earliestUnder(dates, relativePath) : null) ??
      (await birthTime(join(bundleDir, relativePath))) ??
      (extension && !relativePath.endsWith(extension) ? await birthTime(join(bundleDir, `${relativePath}${extension}`)) : null)
    if (when === null) continue
    addedAt[entryKey(group, entry)] = new Date(when).toISOString()
  }
  return addedAt
}
