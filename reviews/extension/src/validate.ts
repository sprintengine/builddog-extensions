// Readers for what agents and the panel send. Every field is checked, extra
// fields are refused, and each refusal is a sentence that the caller can act
// on. Text that an agent wrote is cleaned (see `cleanText`) before its length
// is checked, so what is stored is what was measured.

import { cleanLine, cleanText, LIMITS, SEVERITIES, type Severity, VERDICTS, type Verdict } from './model'

export class InputError extends Error {}

/** A refusal of an operation, with a code that says what kind it is. */
export class OpError extends Error {
  readonly code: 'not_found' | 'not_allowed' | 'conflict' | 'unavailable'
  constructor(code: OpError['code'], message: string) {
    super(message)
    this.code = code
  }
}

export type Fields = Record<string, unknown>

/** The object that a call sent, with no fields beyond `allowed`. */
export function fields(value: unknown, allowed: readonly string[], where = 'The call'): Fields {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new InputError(`${where} takes an object.`)
  const extra = Object.keys(value).filter((key) => !allowed.includes(key))
  if (extra.length > 0) {
    const names = extra.map((key) => `"${key}"`).join(', ')
    throw new InputError(
      `${names} ${extra.length === 1 ? 'is not a field' : 'are not fields'} of ${where.toLowerCase()}. It takes ${allowed.map((key) => `"${key}"`).join(', ')}.`,
    )
  }
  return value as Fields
}

export function text(input: Fields, key: string, options: { max: number; required?: boolean; oneLine?: boolean }): string | undefined {
  const value = input[key]
  if (value === undefined || value === null) {
    if (options.required) throw new InputError(`"${key}" is required.`)
    return undefined
  }
  if (typeof value !== 'string') throw new InputError(`"${key}" must be a string.`)
  const clean = options.oneLine ? cleanLine(value) : cleanText(value).trim()
  if (clean.length === 0) {
    if (options.required) throw new InputError(`"${key}" must not be empty.`)
    return undefined
  }
  if (clean.length > options.max) throw new InputError(`"${key}" has at most ${options.max} characters.`)
  return clean
}

export function reviewId(input: Fields, key = 'id'): string {
  const value = input[key]
  if (typeof value !== 'string' || !/^r[1-9][0-9]{0,8}$/.test(value)) {
    throw new InputError(`"${key}" must be a review's id, such as "r3".`)
  }
  return value
}

function lineNumber(input: Fields, key: string, required: boolean): number | undefined {
  const value = input[key]
  if (value === undefined || value === null) {
    if (required) throw new InputError(`"${key}" is required.`)
    return undefined
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > LIMITS.line) {
    throw new InputError(`"${key}" must be a line number from 1.`)
  }
  return value
}

function oneOf<T extends string>(input: Fields, key: string, allowed: readonly T[]): T {
  const value = input[key]
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new InputError(`"${key}" must be one of ${allowed.map((name) => `"${name}"`).join(', ')}.`)
  }
  return value as T
}

export const severity = (input: Fields): Severity => oneOf(input, 'severity', SEVERITIES)
export const verdict = (input: Fields): Verdict => oneOf(input, 'verdict', VERDICTS)

/**
 * A path in the repository, as a reviewer names a file: relative, with no
 * `..` part, because the panel opens it in a workspace.
 */
function filePath(input: Fields, key = 'file'): string {
  const raw = text(input, key, { max: LIMITS.file, required: true, oneLine: true }) as string
  const path = raw.replace(/^(\.\/)+/, '')
  if (path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.split(/[\\/]/).includes('..') || path.length === 0) {
    throw new InputError(`"${key}" must be a path inside the repository, such as "src/app.ts".`)
  }
  return path
}

/**
 * A GitHub pull request's address, as `https://github.com/<owner>/<repo>/pull/<number>`.
 * An address of one of its tabs (`/files`, `/commits`) is read as the pull request.
 */
export function pullRequest(value: unknown, key: string): { url: string; owner: string; repo: string; number: number } {
  if (typeof value !== 'string') throw new InputError(`"${key}" must be a pull request's address.`)
  const trimmed = value.trim()
  if (trimmed.length > LIMITS.url) throw new InputError(`"${key}" has at most ${LIMITS.url} characters.`)
  const match = /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,9})(?:[/?#].*)?$/.exec(trimmed)
  if (!match || match[2] === '.' || match[2] === '..') {
    throw new InputError(`"${key}" must be a GitHub pull request's address, such as https://github.com/owner/repo/pull/12.`)
  }
  const [, owner, repo, number] = match as unknown as [string, string, string, string]
  return { url: `https://github.com/${owner}/${repo}/pull/${number}`, owner, repo, number: Number(number) }
}

/**
 * Whether a git ref name is one that Reviews hands to a reviewer: letters,
 * digits and `. _ / -` only, never `..`, and not starting with `-`. Git allows
 * far more (`;`, `$`, `|`, backticks), and a branch's name is chosen by
 * whoever made it, so a name outside this set is never put in a prompt.
 */
export function isRefName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= LIMITS.ref && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !value.includes('..')
}

/** A branch name that an agent names, such as `base`. */
export function refName(value: unknown, key: string): string {
  if (!isRefName(value)) throw new InputError(`"${key}" must be a branch name, such as "main" or "origin/main".`)
  return value
}

/** The branch that a workspace is on, refused when its name is not one that Reviews hands to a reviewer. */
export function branchToReview(value: string): string {
  if (!isRefName(value)) {
    throw new OpError(
      'not_allowed',
      'This branch’s name holds characters other than letters, digits and . _ / -, so Reviews will not hand it to a reviewer, who would pass it to git. Rename the branch, or review its pull request instead.',
    )
  }
  return value
}

/** A runtime or model id, as BuildDog's agent picker names them. */
export function agentId(value: unknown, key: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/.test(value) || value.length > LIMITS.id) {
    throw new InputError(`"${key}" must be an id such as "claude-code".`)
  }
  return value
}

export type AgentChoice = { cli: string; model?: string }

export function agentChoice(value: unknown, where: string): AgentChoice {
  const input = fields(value, ['cli', 'model'], where)
  const cli = agentId(input.cli, `${where}.cli`)
  if (input.model === undefined || input.model === null || input.model === '') return { cli }
  return { cli, model: agentId(input.model, `${where}.model`) }
}

export type FindingInput = {
  file: string
  line: number
  endLine?: number
  severity: Severity
  title: string
  detail: string
  failure?: string
  suggestion?: string
}

export function finding(value: unknown, where: string): FindingInput {
  const input = fields(value, ['file', 'line', 'endLine', 'severity', 'title', 'detail', 'failure', 'suggestion'], `The finding ${where}`)
  try {
    const file = filePath(input)
    const line = lineNumber(input, 'line', true) as number
    const endLine = lineNumber(input, 'endLine', false)
    if (endLine !== undefined && endLine < line) throw new InputError('"endLine" must not come before "line".')
    const result: FindingInput = {
      file,
      line,
      severity: severity(input),
      title: text(input, 'title', { max: LIMITS.title, required: true, oneLine: true }) as string,
      detail: text(input, 'detail', { max: LIMITS.detail, required: true }) as string,
    }
    if (endLine !== undefined && endLine !== line) result.endLine = endLine
    const failure = text(input, 'failure', { max: LIMITS.failure })
    if (failure) result.failure = failure
    const suggestion = text(input, 'suggestion', { max: LIMITS.suggestion })
    if (suggestion) result.suggestion = suggestion
    return result
  } catch (error) {
    if (error instanceof InputError) throw new InputError(`In the finding ${where}: ${error.message}`)
    throw error
  }
}

/** A finding's id, such as "f3". */
export function findingId(value: unknown, key: string): string {
  if (typeof value !== 'string' || !/^f[1-9][0-9]{0,8}$/.test(value)) throw new InputError(`"${key}" must be a finding's id, such as "f3".`)
  return value
}

/** A list of from 1 to `max` findings' ids, each once. */
export function findingIds(value: unknown, key: string, max: number): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > max) throw new InputError(`"${key}" must list from 1 to ${max} findings.`)
  const ids = value.map((each) => findingId(each, key))
  if (new Set(ids).size !== ids.length) throw new InputError(`"${key}" names a finding twice.`)
  return ids
}

/** What went wrong, as a sentence. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
