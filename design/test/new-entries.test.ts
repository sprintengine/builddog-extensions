// The "arrived since you last looked" rule that the door's markers follow.
// Each case is one that the markers would get wrong in a way the person cannot
// see: a first visit that lights up every component, a repeat visit that keeps
// showing the same ones, a system with no dates that marks everything, and a
// clock that ran ahead.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entryKey } from '../extension/src/contract'
import { NEW_FOR_DAYS, newEntryKeys } from '../extension/src/new-entries'

const NOW = new Date('2026-09-08T12:00:00.000Z')

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString()
}

test('the entry key is the manifest group and the manifest string as written', () => {
  assert.equal(entryKey('components', 'badge'), 'components:badge')
  assert.equal(entryKey('patterns', 'patterns/context-rail.html'), 'patterns:patterns/context-rail.html')
  assert.notEqual(entryKey('components', 'badge'), entryKey('glyphs', 'badge'))
})

test('a system never opened before marks only the recent arrivals', () => {
  const marked = newEntryKeys({
    addedAt: {
      'components:ancient': daysAgo(900),
      'components:old': daysAgo(NEW_FOR_DAYS + 1),
      'components:fresh': daysAgo(2),
      'patterns:patterns/new-thing.html': daysAgo(NEW_FOR_DAYS - 1),
    },
    seenAt: null,
    now: NOW,
  })
  assert.deepEqual([...marked].sort(), ['components:fresh', 'patterns:patterns/new-thing.html'])
})

test('a system seen before marks exactly what arrived after that visit', () => {
  const marked = newEntryKeys({
    addedAt: {
      'components:ancient': daysAgo(900),
      // Stamped at the moment of the visit, so it was on screen then.
      'components:on-screen-then': daysAgo(10),
      'components:after': daysAgo(9),
      'glyphs:glyphs/late.svg': daysAgo(9.5),
    },
    seenAt: daysAgo(10),
    now: NOW,
  })
  assert.deepEqual([...marked].sort(), ['components:after', 'glyphs:glyphs/late.svg'])
})

test('a very old visit marks what came after it, not only the recent window', () => {
  const marked = newEntryKeys({
    addedAt: { 'components:a': daysAgo(400), 'components:b': daysAgo(900) },
    seenAt: daysAgo(800),
    now: NOW,
  })
  assert.deepEqual([...marked], ['components:a'])
})

test('no dates means no markers at all', () => {
  assert.equal(newEntryKeys({ addedAt: undefined, seenAt: null, now: NOW }).size, 0)
  assert.equal(newEntryKeys({ addedAt: null, seenAt: daysAgo(3), now: NOW }).size, 0)
  assert.equal(newEntryKeys({ addedAt: {}, seenAt: null, now: NOW }).size, 0)
  assert.equal(
    newEntryKeys({ addedAt: { 'components:a': 'not a date', 'components:b': '' }, seenAt: null, now: NOW }).size,
    0,
  )
})

test('a last visit that does not parse falls back to the first-visit rule', () => {
  const marked = newEntryKeys({
    addedAt: { 'components:fresh': daysAgo(1), 'components:old': daysAgo(400) },
    seenAt: 'yesterday-ish',
    now: NOW,
  })
  assert.deepEqual([...marked], ['components:fresh'])
})

test('a date in the future counts as new, whether or not the system was seen', () => {
  const future = { 'components:future': '2027-01-01T00:00:00.000Z' }
  assert.deepEqual([...newEntryKeys({ addedAt: future, seenAt: daysAgo(1), now: NOW })], ['components:future'])
  assert.deepEqual([...newEntryKeys({ addedAt: future, seenAt: null, now: NOW })], ['components:future'])
})

test('the window can be shortened', () => {
  assert.equal(NEW_FOR_DAYS, 30)
  assert.equal(newEntryKeys({ addedAt: { 'components:a': daysAgo(3) }, seenAt: null, now: NOW, days: 2 }).size, 0)
})
