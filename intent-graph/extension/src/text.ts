// Words from a chat, made ready to draw. Everything here comes from an agent, a
// person or a model, so it is only ever cut and cleaned, never read as anything
// but text.

/** The longest title. Two lines of a narrow panel hold about this much. */
export const TITLE_MAX = 200
/** The longest quiet line under a title. */
export const LINE_MAX = 200

/** Text cut to `max` characters at a word where there is one near, with an ellipsis when it was cut. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text
  let head = text.slice(0, max - 1)
  // Half of a character that takes two places would draw as a broken one.
  if (/[\uD800-\uDBFF]$/u.test(head)) head = head.slice(0, -1)
  const space = head.lastIndexOf(' ')
  return `${(space > max * 0.7 ? head.slice(0, space) : head).trimEnd()}…`
}

/** Markdown as plain text on one line, cut to `max`. Only its marks are taken out; names such as `use_draft` keep theirs. */
export function plain(markdown: string, max = TITLE_MAX): string {
  // A long reply is not read whole for its first words.
  const text = markdown
    .slice(0, max * 8)
    .replace(/^\s*(```|~~~).*$/gmu, ' ')
    .replace(/^\s{0,3}(#{1,6}|>+|[-*+]|\d{1,3}[.)])\s+/gmu, '')
    .replace(/^\s*([-*_])(\s*\1){2,}\s*$/gmu, ' ')
    .replace(/!?\[([^\]\n]*)\]\([^)\s]*\)/gu, '$1')
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/gu, '$2')
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+?)(?<=\S)\*(?![\w*])/gu, '$1')
    .replace(/(?<!\w)_(?=\S)([^_\n]+?)(?<=\S)_(?!\w)/gu, '$1')
    .replace(/`+([^`\n]+)`+/gu, '$1')
    .replace(/\s+/gu, ' ')
    .trim()
  return cut(text, max)
}

/** A path short enough for a narrow panel: its last three parts. */
export function shortPath(path: string): string {
  const parts = path.split(/[\\/]/u).filter(Boolean)
  return cut(parts.length > 3 ? `…/${parts.slice(-3).join('/')}` : path, LINE_MAX)
}

export const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** Lines added and removed, in words that a quiet line holds; empty when nothing changed. */
export function lineCounts(added = 0, removed = 0): string {
  return [added > 0 ? `+${added}` : '', removed > 0 ? `−${removed}` : ''].filter(Boolean).join(' ')
}
