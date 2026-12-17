// The door's rows in the sidebar, checked by the rules that BuildDog's window
// checks them with, and carried through the SDK's fake frame.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { doorNavProblem } from '@builddog/extension-sdk'
import { createFakeFrameHost } from '@builddog/extension-sdk/testing'

import { boardNav } from '../extension/src/door/nav'
import { shortTime } from '../extension/src/door/words'
import type { CanvasBoardSummary } from '../extension/src/shared/types'
import { manifest } from './manifest'

const NOW = Date.UTC(2026, 11, 17, 12, 0, 0)

function board(id: string, name: string, minutesAgo: number): CanvasBoardSummary {
  return { id, name, elementCount: 3, modifiedAt: NOW - minutesAgo * 60_000 }
}

test('the boards make a list that the sidebar takes, with a row for a new board', () => {
  const nav = boardNav([board('b1', 'Architecture', 0), board('b2', 'Flows', 90)], 'b2', NOW)
  assert.equal(doorNavProblem(nav), null)
  assert.deepEqual(
    nav.items.map((item) => [item.id, item.label, item.detail]),
    [
      ['b1', 'Architecture', 'now'],
      ['b2', 'Flows', '1h'],
    ],
  )
  assert.equal(nav.selected, 'b2')
  assert.equal(nav.create?.label, 'New board')
  assert.deepEqual(
    nav.items[0]?.menu?.map((item) => [item.id, item.danger === true]),
    [
      ['rename', false],
      ['delete', true],
    ],
  )
  const many = Array.from({ length: 1_200 }, (_, at) => board(`b${at}`, `Board ${at}`, at))
  assert.equal(doorNavProblem(boardNav(many, null, NOW)), null, 'a long list is cut to what the sidebar takes')
})

test('the time beside a board is short', () => {
  assert.equal(shortTime(NOW - 30_000, NOW), 'now')
  assert.equal(shortTime(NOW - 5 * 60_000, NOW), '5m')
  assert.equal(shortTime(NOW - 3 * 3_600_000, NOW), '3h')
  assert.equal(shortTime(NOW - 2 * 86_400_000, NOW), '2d')
  assert.equal(shortTime(NOW - 40 * 86_400_000, NOW), 'Nov 7')
})

test('the door sets its rows and hears them pressed through the frame', async () => {
  const frame = createFakeFrameHost({ manifest })
  const studio = frame.studio({ point: 'doors', id: 'canvas' })
  assert.ok(studio.nav, 'a door with a sidebar has nav')
  await studio.nav.set(boardNav([board('b1', 'Architecture', 0)], 'b1', NOW))
  assert.equal(frame.nav.canvas?.items[0]?.label, 'Architecture')
  const heard: unknown[] = []
  studio.on('nav.select', (payload) => heard.push(['select', payload.id]))
  studio.on('nav.create', () => heard.push(['create']))
  studio.on('nav.menu', (payload) => heard.push(['menu', payload.id, payload.action]))
  frame.selectNavRow('canvas', 'b1')
  frame.pressNavCreate('canvas')
  frame.chooseNavMenu('canvas', 'b1', 'delete')
  assert.deepEqual(heard, [['select', 'b1'], ['create'], ['menu', 'b1', 'delete']])
})
