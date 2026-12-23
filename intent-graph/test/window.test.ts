import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { TimelineItem } from '@builddog/extension-sdk/surfaces'

import { measure } from '../extension/src/size'
import { NEWEST, showPart } from '../extension/src/window'

const many = (count: number, more: Partial<TimelineItem> = {}): TimelineItem[] =>
  Array.from({ length: count }, (_, index) => ({ key: `s:${index}`, title: `Step ${index}`, ...more }))

test('a chat that fits is shown whole', () => {
  const shown = showPart(many(20), NEWEST, 100_000)
  assert.equal(shown.items.length, 20)
  assert.deepEqual([shown.before, shown.after], [0, 0])
})

test('a chat that does not fit keeps its newest items, and its start stands still as items join', () => {
  const all = many(300)
  const shown = showPart(all, NEWEST, 10_000)
  assert.equal(shown.items.at(-1)?.key, 's:299')
  assert.ok(shown.before > 0)
  assert.ok(measure(shown.items) <= 10_000)
  const later = showPart([...all, { key: 's:300', title: 'Step 300' }], shown.part, 10_000)
  assert.equal(later.items[0]?.key, shown.items[0]?.key)
  assert.equal(later.items.at(-1)?.key, 's:300')
})

test('the number of items has a limit too', () => {
  assert.ok(showPart(many(50), NEWEST, 1_000_000, 20).items.length <= 20)
})

test('an earlier part stays where it is, in place of the newest items', () => {
  const shown = showPart(many(300), { from: 's:10', stays: true }, 10_000)
  assert.equal(shown.items[0]?.key, 's:10')
  assert.equal(shown.before, 10)
  assert.ok(shown.after > 0)
  assert.equal(shown.part.stays, true)
  // Once it reaches the newest item it follows again.
  assert.equal(showPart(many(300), { from: 's:290', stays: true }, 10_000).part.stays, false)
})

test('a step whose sub-agent started before the part keeps its header', () => {
  const all: TimelineItem[] = [
    { key: 'l:1', kind: 'branch', title: 'Outer' },
    { key: 'l:2', kind: 'branch', title: 'Inner', branch: 'l:1' },
    ...many(300, { branch: 'l:2' }),
  ]
  const shown = showPart(all, NEWEST, 10_000)
  assert.deepEqual(shown.items.slice(0, 2).map((item) => item.key), ['l:1', 'l:2'])
  assert.ok(measure(shown.items) <= 10_000)
})
