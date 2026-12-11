// Folders and repositories for the worker's tests. Every folder is made under
// the system's temporary folder and removed by the test that made it.

import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const EXTENSION_ROOT = new URL('../extension/', import.meta.url).pathname
export const EXAMPLE_DIR = join(EXTENSION_ROOT, 'assets', 'example')
export const TEMPLATES_DIR = join(EXTENSION_ROOT, 'assets', 'templates')

/** A fresh empty folder, by its real path (on macOS the temporary folder is behind a link). */
export function scratch(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), `design-${prefix}-`)))
}

/** A copy of the example system in a fresh folder. */
export function exampleCopy(): string {
  const dir = scratch('example')
  cpSync(EXAMPLE_DIR, dir, { recursive: true })
  return dir
}

export function remove(...paths: string[]): void {
  for (const path of paths) rmSync(path, { recursive: true, force: true })
}

/** A JSON document that a test edits freely: a manifest or a token document. */
// biome-ignore lint/suspicious/noExplicitAny: a test reaches into fixture JSON by path, and typing each document would only hide what it changes.
export type Loose = Record<string, any>

export function editJson(path: string, mutate: (value: Loose) => void): void {
  const value = JSON.parse(readFileSync(path, 'utf8')) as Loose
  mutate(value)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

export function editManifest(bundleDir: string, mutate: (manifest: Loose) => void): void {
  editJson(join(bundleDir, 'design-system.json'), mutate)
}

export function editTokens(bundleDir: string, mutate: (tokens: Loose) => void): void {
  editJson(join(bundleDir, 'foundations', 'tokens.tokens.json'), mutate)
}

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: GIT_ENV })
}

/** Stage everything and commit it, dated `when`. */
export function commitAt(repo: string, when: string, message: string): void {
  git(repo, 'add', '-A')
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', message], {
    encoding: 'utf8',
    env: { ...GIT_ENV, GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when },
  })
}

/** Every file under a folder with its bytes, to check that nothing changed. */
export function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out[full.slice(dir.length)] = readFileSync(full, 'base64')
    }
  }
  walk(dir)
  return out
}
