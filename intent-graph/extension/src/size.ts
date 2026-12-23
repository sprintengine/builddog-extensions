// How large a value is, by the rule that BuildDog measures a panel's data with:
// the length of each text and key, and eight for each value. The SDK does not
// hand out its own measure, so this repeats it (its `surfaces/measure.ts`).

export function measure(value: unknown): number {
  if (typeof value === 'string') return 8 + value.length
  if (value === null || typeof value !== 'object') return 8
  let size = 8
  if (Array.isArray(value)) for (const each of value) size += measure(each)
  else for (const [key, each] of Object.entries(value)) if (each !== undefined) size += key.length + measure(each)
  return size
}
