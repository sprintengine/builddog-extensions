// Amounts in words, the same way that the Traffic Mac app writes them.

export function size(bytes: number): string {
  if (bytes < 1000) return `${Math.round(bytes)} B`
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000
    unit += 1
  }
  return `${value.toFixed(value < 9.95 ? 1 : 0)} ${units[unit]}`
}

export const speed = (bytes: number): string => `${size(bytes)}/s`

/** A share from 0 to 1. */
export const percent = (share: number): string => `${(share * 100).toFixed(share < 0.0995 ? 1 : 0)}%`

/** Memory is counted in powers of 1024, so that a 16 GB Mac says 16 GB. */
export function memory(bytes: number): string {
  const mb = bytes / 1_048_576
  return mb < 1000 ? `${mb.toFixed(0)} MB` : `${(mb / 1024).toFixed(1)} GB`
}

export const wholeSize = (bytes: number): string => `${(bytes / 1_073_741_824).toFixed(0)} GB`

export function duration(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  if (hours >= 48) return `${Math.floor(hours / 24)} days`
  if (hours >= 1) return hours === 1 ? '1 hour' : `${hours} hours`
  return `${Math.max(1, Math.floor(seconds / 60))} min`
}

export const downAndUp = (bytes: { down: number; up: number }, format: (n: number) => string): string =>
  `${format(bytes.down)} down, ${format(bytes.up)} up`

export const arrows = (bytes: { down: number; up: number }, format: (n: number) => string): string =>
  `↓ ${format(bytes.down)}\u2003↑ ${format(bytes.up)}`
