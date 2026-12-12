// Adding a design system to a project, replacing it, and removing it.
//
// A new system is written to `<project>/design-system/` from a starting point:
// a copy of a system (the example, or one that the rail lists), or an empty
// system made from the templates. The copy is written into a hidden folder
// beside it first, and moved into place only once it is whole, so a failure
// never leaves half a system at `design-system/`. The source is never changed.
//
// The protections of the old attach are kept. An existing `design-system/` is
// never written over unless the person asked to replace it. A source that holds
// a link leading out of it is refused before anything is copied, because the
// copy would carry the link into the project, where an agent is told to read.
// And the copy's manifest records where it came from and when.

import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

import type { AddResult, BundleManifest, RemoveResult } from '../contract'
import { isInsideOrEqual } from './confined'
import { MANIFEST_FILENAME, parseManifest, SCHEMA_VERSION, SYSTEM_DIRNAME } from './manifest'

/** Where a new system's content comes from, once the request is checked. */
export type AddSource =
  /** A copy of the system in this folder. */
  | { kind: 'copy'; dir: string }
  /** An empty system, made from the templates in this folder. */
  | { kind: 'empty'; templatesDir: string; name: string; summary: string }

const AUTHORED_FOLDERS = ['foundations', 'components', 'patterns', 'glyphs', 'assets', 'catalog'] as const

// The naming grammar is part of the schema's contract and is written the same into every manifest.
const NAMING_GRAMMAR: Record<string, string> = {
  tokens:
    "<tier>.<group...>.<name> — tier is 'ref' or 'sem'; every segment is lowercase kebab-case; nesting follows DTCG groups; aliases reference the full dotted path as {tier.group.name}",
  cssVariables:
    "'--' plus the token path with '.' replaced by '-' (sem.color.bg.app -> --sem-color-bg-app); components consume only the --sem-* set",
  components: 'kebab-case directory under components/, containing component.html, component.css, and component.md',
  glyphs: 'kebab-case concept name, one concept per SVG; strokes and fills use currentColor',
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A name in kebab case, as the manifest's `name` must be. */
export function kebabCaseName(value: string): string {
  const name = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return name || SYSTEM_DIRNAME
}

function summaryOf(raw: string): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim()
  if (!collapsed) return 'A design system made in BuildDog.'
  return collapsed.length > 160 ? `${collapsed.slice(0, 159).trimEnd()}…` : collapsed
}

/** The manifest of a new, empty system. */
export function freshManifest(name: string, summary: string): BundleManifest {
  return {
    schemaVersion: SCHEMA_VERSION,
    name: kebabCaseName(name),
    version: '0.1.0',
    summary: summaryOf(summary),
    modes: ['light', 'dark'],
    namingGrammar: { ...NAMING_GRAMMAR },
    contents: { foundations: [], components: [], patterns: [], glyphs: [], assets: [] },
    derived: {
      'foundations/tokens.css': 'scripts/build-tokens.mjs',
      'catalog/index.html': 'scripts/build-catalog.mjs',
    },
    provenance: {
      authoredBy: 'sprintengine',
      sourceLibraryId: null,
      sourceLibraryVersion: null,
      releasedAt: null,
      attachedAt: null,
    },
  }
}

/**
 * The bundle-relative path of the first link in a folder that is not confined
 * to it, or null when the whole tree may be copied as it is. A link with an
 * absolute target is refused, because the copy would still lead back to the
 * source. A relative link that resolves outside the folder, or cannot be
 * resolved, is refused too.
 */
export async function findEscapingLink(dir: string): Promise<string | null> {
  const base = await realpath(dir)
  const walk = async (current: string): Promise<string | null> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      if (entry.isSymbolicLink()) {
        const inside = relative(base, path)
        const target = await readlink(path).catch(() => null)
        if (target === null || isAbsolute(target)) return inside
        const resolved = await realpath(path).catch(() => null)
        if (resolved === null || (resolved !== base && !resolved.startsWith(base + sep))) return inside
      } else if (entry.isDirectory()) {
        const found = await walk(path)
        if (found !== null) return found
      }
    }
    return null
  }
  return walk(base)
}

/**
 * Copy a folder into `destination`, which must not exist yet. Links are copied
 * as links with the same relative target, which `findEscapingLink` has
 * checked. A file is never written over.
 */
async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination)
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name)
    const to = join(destination, entry.name)
    if (entry.isDirectory()) await copyTree(from, to)
    else if (entry.isSymbolicLink()) await symlink(await readlink(from), to)
    else if (entry.isFile()) await copyFile(from, to, constants.COPYFILE_EXCL)
  }
}

/** Make an empty system in `destination` from the templates: the folders, the governance files and the scripts. */
async function scaffoldTree(templatesDir: string, destination: string): Promise<void> {
  const scripts = (await readdir(join(templatesDir, 'scripts'))).filter((name) => name.endsWith('.mjs')).sort()
  if (scripts.length === 0) throw new Error(`The templates have no scripts (looked in ${join(templatesDir, 'scripts')}).`)
  await mkdir(destination)
  for (const folder of AUTHORED_FOLDERS) await mkdir(join(destination, folder))
  for (const file of ['USAGE.md', 'AGENTS.md']) {
    await copyFile(join(templatesDir, file), join(destination, file), constants.COPYFILE_EXCL)
  }
  await mkdir(join(destination, 'scripts'))
  for (const script of scripts) {
    await copyFile(join(templatesDir, 'scripts', script), join(destination, 'scripts', script), constants.COPYFILE_EXCL)
  }
}

type Kind = 'missing' | 'dir' | 'link' | 'other'

async function kindOf(path: string): Promise<Kind> {
  try {
    const info = await lstat(path)
    return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'dir' : 'other'
  } catch {
    return 'missing'
  }
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  )
}

/** A hidden name beside `design-system/` that nothing else uses. */
function besideName(root: string, purpose: string): string {
  return join(root, `.design-system-${purpose}-${randomBytes(6).toString('hex')}`)
}

/**
 * Write a design system into `<root>/design-system/`. `root` must be a project
 * that the caller has checked. With `replace`, an existing system there is
 * swapped for the new one.
 */
export async function addSystem(input: {
  root: string
  source: AddSource
  replace: boolean
  now: () => Date
}): Promise<AddResult> {
  const { source } = input
  if (!(await isFolder(input.root))) {
    return { ok: false, stage: 'target', message: `The project's folder is not there: ${input.root}` }
  }
  const root = await realpath(input.root)
  if ((await kindOf(join(root, MANIFEST_FILENAME))) !== 'missing') {
    return {
      ok: false,
      stage: 'target',
      message: 'This project is itself a design system, so it cannot be given another.',
    }
  }

  // The source is checked before the target, so that a bad source says so whatever the project holds.
  let manifest: BundleManifest
  if (source.kind === 'copy') {
    if (!(await isFolder(source.dir))) {
      return { ok: false, stage: 'source', message: `That design system's folder is not there: ${source.dir}` }
    }
    // A system that holds this project would be copied into itself without end.
    if (isInsideOrEqual(await realpath(source.dir), root)) {
      return { ok: false, stage: 'source', message: 'That design system holds this project, so it cannot be copied into it.' }
    }
    const escaping = await findEscapingLink(source.dir).catch((error: unknown) => `(${describe(error)})`)
    if (escaping !== null) {
      return {
        ok: false,
        stage: 'source',
        message: `That design system holds a link that leads outside it (${escaping}), so nothing was copied.`,
      }
    }
    try {
      manifest = parseManifest(await readFile(join(source.dir, MANIFEST_FILENAME), 'utf8'))
    } catch (error) {
      return { ok: false, stage: 'source', message: `That folder is not a design system: ${describe(error)}` }
    }
    manifest.provenance = {
      ...manifest.provenance,
      sourceLibraryId: manifest.name,
      sourceLibraryVersion: manifest.version,
      attachedAt: input.now().toISOString(),
    }
  } else {
    manifest = freshManifest(source.name, source.summary)
  }

  const target = join(root, SYSTEM_DIRNAME)
  const existing = await kindOf(target)
  if (existing !== 'missing') {
    if (!input.replace) {
      return {
        ok: false,
        stage: 'conflict',
        message: `${SYSTEM_DIRNAME}/ already exists in this project. Replace it, or remove it first.`,
      }
    }
    if ((await kindOf(join(target, MANIFEST_FILENAME))) === 'missing') {
      return {
        ok: false,
        stage: 'conflict',
        message: `${SYSTEM_DIRNAME}/ in this project holds no ${MANIFEST_FILENAME}, so it is not a design system and is left alone.`,
      }
    }
  }

  const json = `${JSON.stringify(manifest, null, 2)}\n`
  const staging = besideName(root, 'staging')
  try {
    if (source.kind === 'copy') await copyTree(await realpath(source.dir), staging)
    else await scaffoldTree(source.templatesDir, staging)
    // The copied manifest is replaced, never written through, because it may be a link.
    const manifestPath = join(staging, MANIFEST_FILENAME)
    await unlink(manifestPath).catch(() => undefined)
    await writeFile(manifestPath, json, { flag: 'wx' })
    parseManifest(await readFile(manifestPath, 'utf8'))
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    return { ok: false, stage: 'copy', message: `Could not write the design system into the project: ${describe(error)}` }
  }

  if (existing === 'missing') {
    try {
      if ((await kindOf(target)) !== 'missing') throw Object.assign(new Error('exists'), { code: 'EEXIST' })
      await rename(staging, target)
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      const appeared = (await kindOf(target)) !== 'missing'
      return appeared
        ? { ok: false, stage: 'conflict', message: `${SYSTEM_DIRNAME}/ appeared in this project while the system was being written.` }
        : { ok: false, stage: 'copy', message: `Could not move the design system into place: ${describe(error)}` }
    }
  } else {
    // Swap: the old system steps aside, the new one moves in, and only then is the old one removed.
    const aside = besideName(root, 'replaced')
    try {
      await rename(target, aside)
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      return { ok: false, stage: 'copy', message: `Could not move the old design system aside: ${describe(error)}` }
    }
    try {
      await rename(staging, target)
    } catch (error) {
      await rename(aside, target).catch(() => undefined)
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
      return { ok: false, stage: 'copy', message: `Could not move the new design system into place: ${describe(error)}` }
    }
    // A link is removed as a link, never the folder that it leads to.
    await rm(aside, { recursive: true, force: true }).catch(() => undefined)
  }

  return { ok: true, path: join(input.root, SYSTEM_DIRNAME), name: manifest.name, version: manifest.version }
}

/**
 * Remove `<root>/design-system/`. A folder there that holds no manifest is not
 * a design system and is left alone. A link there is removed as a link. A
 * system that sits at the project's root is never touched, because only
 * `design-system/` is ever removed.
 */
export async function removeSystem(root: string): Promise<RemoveResult> {
  if (!(await isFolder(root))) return { ok: false, message: `The project's folder is not there: ${root}` }
  const target = join(root, SYSTEM_DIRNAME)
  const kind = await kindOf(target)
  if (kind === 'missing') return { ok: true, removed: false }
  if (kind === 'other' || (kind === 'dir' && (await kindOf(join(target, MANIFEST_FILENAME))) === 'missing')) {
    return {
      ok: false,
      message: `${SYSTEM_DIRNAME}/ in this project holds no ${MANIFEST_FILENAME}, so it is not a design system and is left alone.`,
    }
  }
  try {
    await rm(target, { recursive: kind === 'dir', force: true })
    return { ok: true, removed: true }
  } catch (error) {
    return { ok: false, message: `Could not remove ${SYSTEM_DIRNAME}/: ${describe(error)}` }
  }
}

/** The project's name, for an empty system that is given none. */
export function defaultSystemName(projectName: string, root: string): string {
  return projectName.trim() || basename(root)
}
