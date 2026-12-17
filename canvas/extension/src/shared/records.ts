/**
 * A record here is a plain object with string keys, which is what `JSON.parse`
 * yields for `{…}`. Arrays are not records.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
