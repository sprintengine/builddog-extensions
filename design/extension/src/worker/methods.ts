// The methods that the door calls, as contract.ts names them.
//
// Every path that a call names is checked against what the server knows: a
// system is read only when it belongs to a listed project (or is the example),
// a copy is taken only from a listed system, and only a listed project's root
// is written to. The door is not trusted to name a folder.

import { dirname, isAbsolute, resolve } from 'node:path'

import {
  getModuleStorage,
  type MainHost,
  type ModuleMethodParsed,
  type ModuleMethodRegistrations,
  type WorkspaceContextService,
  WorkspaceContextToken,
} from '@builddog/extension-sdk'

import type { AddParams, DesignMethods, ProjectRow, StartingPoint } from '../contract'
import { type AddSource, addSystem, defaultSystemName, removeSystem } from './add'
import { readBundle, readIdentity } from './bundle-read'
import { foldProjects, type KnownProject, type SystemPlace, systemPlaceOf } from './projects'

const SEEN_KEY = 'seen'
const MAX_PATH_CHARS = 4096

export type DesignOptions = {
  /** The clock for provenance and "last looked" stamps. */
  now?: () => Date
}

type Placed = KnownProject & { place: SystemPlace | null }

function noParams(value: unknown): ModuleMethodParsed<Record<string, never>> {
  return value === undefined || value === null || (typeof value === 'object' && !Array.isArray(value))
    ? { ok: true, params: {} }
    : { ok: false, message: 'This method takes no parameters.' }
}

function isPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_PATH_CHARS && isAbsolute(value)
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function pathParam(key: 'path' | 'root') {
  return (value: unknown): ModuleMethodParsed<never> => {
    const params = record(value)
    const path = params?.[key]
    return isPath(path)
      ? ({ ok: true, params: { [key]: path } } as unknown as ModuleMethodParsed<never>)
      : { ok: false, message: `"${key}" must be an absolute path.` }
  }
}

function startingPoint(value: unknown): StartingPoint | null {
  const from = record(value)
  if (from?.kind === 'example') return { kind: 'example' }
  if (from?.kind === 'empty') return { kind: 'empty' }
  if (from?.kind === 'system' && isPath(from.path)) return { kind: 'system', path: from.path }
  return null
}

function addParams(value: unknown): ModuleMethodParsed<AddParams> {
  const params = record(value)
  if (!params || !isPath(params.root)) return { ok: false, message: '"root" must be an absolute path.' }
  const from = startingPoint(params.from)
  if (!from) return { ok: false, message: '"from" must be the example, an empty system, or a system by its path.' }
  if (params.replace !== undefined && typeof params.replace !== 'boolean') {
    return { ok: false, message: '"replace" must be true or false.' }
  }
  for (const key of ['name', 'summary'] as const) {
    const text = params[key]
    if (text !== undefined && (typeof text !== 'string' || text.length > 2000)) {
      return { ok: false, message: `"${key}" must be text.` }
    }
  }
  return {
    ok: true,
    params: {
      root: params.root,
      from,
      ...(params.replace === true ? { replace: true } : {}),
      ...(typeof params.name === 'string' ? { name: params.name } : {}),
      ...(typeof params.summary === 'string' ? { summary: params.summary } : {}),
    },
  }
}

export function designMethods(studio: MainHost, options: DesignOptions = {}): ModuleMethodRegistrations<DesignMethods> {
  const now = options.now ?? (() => new Date())
  const storage = getModuleStorage(studio)
  let assets: { example: string; templates: string } | null = null
  // Resolved on first use: `getAssetPath` checks the file's bytes, which `activate` should not wait for.
  const assetDirs = () => {
    assets ??= {
      example: dirname(studio.getAssetPath('assets/example/design-system.json')),
      templates: dirname(studio.getAssetPath('assets/templates/USAGE.md')),
    }
    return assets
  }

  const workspaces = async () => {
    const service: WorkspaceContextService | undefined = studio.getService(WorkspaceContextToken)
    if (!service) return []
    return service.list(studio.supports('workspace-history') ? { includeClosed: true } : undefined)
  }

  const placedProjects = async (): Promise<Placed[]> => {
    const projects = await foldProjects(await workspaces())
    return Promise.all(projects.map(async (project) => ({ ...project, place: await systemPlaceOf(project.root) })))
  }

  const projectAt = async (root: string): Promise<Placed | null> =>
    (await placedProjects()).find((project) => project.root === resolve(root)) ?? null

  const isListedSystem = async (path: string): Promise<boolean> =>
    (await placedProjects()).some((project) => project.place?.path === resolve(path))

  const readSeen = async (): Promise<Record<string, string>> => {
    const saved = await storage.get({ key: SEEN_KEY })
    const value = saved.ok ? record(saved.value) : null
    const seen: Record<string, string> = {}
    for (const [path, iso] of Object.entries(value ?? {})) if (typeof iso === 'string') seen[path] = iso
    return seen
  }

  return {
    'systems.list': {
      access: 'read',
      params: noParams,
      handler: async () => {
        const rows = await Promise.all(
          (await placedProjects()).map(async ({ root, name, place }): Promise<ProjectRow> => {
            if (!place) return { root, name, system: null }
            const read = await readIdentity(place.path)
            return {
              root,
              name,
              system: {
                path: place.path,
                attached: place.attached,
                identity: read.ok ? read.identity : null,
                failure: read.ok ? null : { reason: read.reason, message: read.message },
              },
            }
          }),
        )
        return { ok: true, result: { projects: rows } }
      },
    },

    'systems.read': {
      access: 'read',
      params: pathParam('path'),
      handler: async ({ path }: { path: string }) => {
        const wanted = resolve(path)
        if (wanted !== assetDirs().example && !(await isListedSystem(wanted))) {
          return { ok: false, code: 'not_listed', message: 'That folder is not a design system of a project that BuildDog knows.' }
        }
        return { ok: true, result: await readBundle(wanted) }
      },
    },

    'systems.example': {
      access: 'read',
      params: noParams,
      handler: async () => ({ ok: true, result: await readBundle(assetDirs().example) }),
    },

    'systems.add': {
      access: 'operate',
      params: addParams,
      handler: async (params) => {
        const project = await projectAt(params.root)
        if (!project) {
          return { ok: true, result: { ok: false, stage: 'request', message: 'That folder is not a project that BuildDog knows.' } }
        }
        let source: AddSource
        if (params.from.kind === 'example') source = { kind: 'copy', dir: assetDirs().example }
        else if (params.from.kind === 'system') {
          if (!(await isListedSystem(params.from.path))) {
            return {
              ok: true,
              result: { ok: false, stage: 'source', message: 'That folder is not a design system of a project that BuildDog knows.' },
            }
          }
          source = { kind: 'copy', dir: resolve(params.from.path) }
        } else {
          source = {
            kind: 'empty',
            templatesDir: assetDirs().templates,
            name: params.name?.trim() || defaultSystemName(project.name, project.root),
            summary: params.summary ?? '',
          }
        }
        return { ok: true, result: await addSystem({ root: project.root, source, replace: params.replace === true, now }) }
      },
    },

    'systems.remove': {
      access: 'operate',
      params: pathParam('root'),
      handler: async ({ root }: { root: string }) => {
        const project = await projectAt(root)
        if (!project) return { ok: true, result: { ok: false, message: 'That folder is not a project that BuildDog knows.' } }
        return { ok: true, result: await removeSystem(project.root) }
      },
    },

    'systems.seen': {
      access: 'read',
      params: noParams,
      handler: async () => ({ ok: true, result: { seen: await readSeen() } }),
    },

    'systems.markSeen': {
      access: 'operate',
      params: pathParam('path'),
      handler: async ({ path }: { path: string }) => {
        const seenAt = now().toISOString()
        const seen = await readSeen()
        seen[resolve(path)] = seenAt
        const saved = await storage.set({ key: SEEN_KEY, value: seen })
        if (!saved.ok) return { ok: false, code: saved.code, message: saved.message }
        return { ok: true, result: { seenAt } }
      },
    },
  }
}
