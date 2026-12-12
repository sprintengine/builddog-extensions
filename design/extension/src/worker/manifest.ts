// Reading and checking `design-system.json`, schema 1.
//
// Unknown fields are kept as they are, because forward compatibility is part
// of the schema's contract. So the parser answers the parsed value itself,
// never a copy that holds only the fields it knows.

import type { BundleManifest } from '../contract'

export const MANIFEST_FILENAME = 'design-system.json'
export const SCHEMA_VERSION = 1

/** The folder in a project that holds its design system. */
export const SYSTEM_DIRNAME = 'design-system'

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function requireStringMap(value: unknown, field: string): void {
  if (!isRecord(value) || Object.values(value).some((entry) => typeof entry !== 'string')) {
    throw new Error(`design-system.json: "${field}" must be an object of string values`)
  }
}

/** Parse and check a manifest. It throws an error that says what is wrong. */
export function parseManifest(json: string): BundleManifest {
  let parsed: unknown
  try {
    parsed = JSON.parse(json)
  } catch (error) {
    throw new Error(`design-system.json is not valid JSON: ${(error as Error).message}`)
  }
  if (!isRecord(parsed)) throw new Error('design-system.json: top level must be an object')

  const { schemaVersion, name, version, summary, modes } = parsed
  if (!Number.isInteger(schemaVersion) || (schemaVersion as number) < 1) {
    throw new Error('design-system.json: "schemaVersion" must be a positive integer')
  }
  if (typeof name !== 'string' || !NAME_PATTERN.test(name)) {
    throw new Error('design-system.json: "name" must be a non-empty kebab-case string')
  }
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
    throw new Error('design-system.json: "version" must be a semver string')
  }
  if (typeof summary !== 'string' || summary.trim() === '') {
    throw new Error('design-system.json: "summary" must be a non-empty string')
  }
  if (!isStringArray(modes) || !modes.includes('light') || !modes.includes('dark')) {
    throw new Error('design-system.json: "modes" must be a string array including "light" and "dark"')
  }
  requireStringMap(parsed.namingGrammar, 'namingGrammar')

  const contents = parsed.contents
  if (!isRecord(contents)) throw new Error('design-system.json: "contents" must be an object')
  for (const key of ['foundations', 'components', 'patterns', 'glyphs', 'assets']) {
    if (!isStringArray(contents[key])) {
      throw new Error(`design-system.json: "contents.${key}" must be an array of strings`)
    }
  }

  if (parsed.derived !== undefined) requireStringMap(parsed.derived, 'derived')
  else parsed.derived = {}
  if (!isRecord(parsed.provenance)) throw new Error('design-system.json: "provenance" must be an object')

  return parsed as BundleManifest
}

/**
 * Whether a name from a manifest is a path inside the bundle: relative, with
 * no `..` or `.` segment, no empty segment, no backslash and no NUL.
 */
export function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false
  if (value.includes('\0') || value.includes('\\')) return false
  if (value.startsWith('/')) return false
  return !value.split('/').some((segment) => segment === '..' || segment === '.' || segment.length === 0)
}
