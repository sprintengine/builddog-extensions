// The change that an edit asked for, as the lines of a diff, read from the input
// that the agent called its tool with. Each agent words that input its own way.

/** Lines that did not change, kept on each side of a change. */
const CONTEXT = 3

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const linesOf = (text: string): string[] => (text === '' ? [] : text.replace(/\r\n/gu, '\n').replace(/\n$/u, '').split('\n'))

/** One text in place of another: the lines between what both share at the start and at the end. */
export function changedLines(before: string, after: string): string {
  const a = linesOf(before)
  const b = linesOf(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
  return [
    ...a.slice(Math.max(0, head - CONTEXT), head).map((line) => ` ${line}`),
    ...a.slice(head, a.length - tail).map((line) => `-${line}`),
    ...b.slice(head, b.length - tail).map((line) => `+${line}`),
    ...a.slice(a.length - tail, a.length - tail + CONTEXT).map((line) => ` ${line}`),
  ].join('\n')
}

const pathOf = (fields: Record<string, unknown>): string | undefined =>
  [fields.path, fields.file_path, fields.filePath].find((path): path is string => typeof path === 'string' && path !== '')

/** The diff of an edit's input; null when the input does not say what changed. */
export function editDiff(input: unknown): string | null {
  if (typeof input === 'string') return /^(\*\*\* Begin Patch|--- |diff --git |@@ )/mu.test(input) ? input.trimEnd() : null
  if (!isObject(input)) return null
  if (Array.isArray(input.edits)) {
    const parts = input.edits.map((edit) => {
      const diff = editDiff(edit)
      // Where an edit names its own file, the diff says which one each part is of.
      const path = isObject(edit) ? pathOf(edit) : undefined
      return diff === null ? null : path && !/^(\*\*\*|--- |diff )/mu.test(diff) ? `+++ ${path}\n${diff}` : diff
    })
    return parts.length > 0 && parts.every((part) => part !== null) ? parts.join('\n\n') : null
  }
  if (typeof input.patch === 'string') return input.patch.trimEnd()
  if (typeof input.input === 'string') return editDiff(input.input)
  const before = input.old_string ?? input.oldText
  const after = input.new_string ?? input.newText ?? input.content
  if (typeof after !== 'string' || (before !== undefined && typeof before !== 'string')) return null
  return changedLines(before ?? '', after)
}
