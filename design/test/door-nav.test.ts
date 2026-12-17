// The door's list in BuildDog's sidebar, set and pressed through the SDK's
// fake frame host as the window sets and presses it: a row for each project
// that holds a design system, the row of the system on screen selected, and
// presses on a row and on the "New design system" row reaching the door.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { doorNavProblem } from '@builddog/extension-sdk'
import { createFakeFrameHost } from '@builddog/extension-sdk/testing'

import type { ProjectRow } from '../extension/src/contract'
import { designNav, listenToNav, pathOfNavId } from '../extension/src/door/nav'
import { railEntries } from '../extension/src/door/state'
import { manifest } from './manifest'

const DOOR = { point: 'doors', id: 'design' } as const

function project(name: string, system: Partial<NonNullable<ProjectRow['system']>> | null = {}): ProjectRow {
  const root = `/work/${name}`
  return {
    root,
    name,
    system:
      system === null
        ? null
        : {
            path: `${root}/design-system`,
            attached: true,
            identity: {
              path: `${root}/design-system`,
              name: `${name} system`,
              version: '2.4.0',
              summary: 'The in-house system.',
              accent: { light: '#2f6a4a', dark: '#4daf7d' },
            },
            failure: null,
            ...system,
          },
  }
}

const entries = railEntries([
  project('brand'),
  project('app', null),
  project('gone', { identity: null, failure: { reason: 'missing', message: '' } }),
])

test('the list has a row for each project that holds a system, named by the system and then by its project', () => {
  const nav = designNav(entries, { '/work/brand/design-system': 3 }, '/work/brand/design-system')
  assert.equal(doorNavProblem(nav), null, 'BuildDog takes the list')
  assert.deepEqual(nav.items, [
    { id: '/work/brand/design-system', label: 'brand system', detail: 'brand · 2.4.0 · 3 new' },
    { id: '/work/gone/design-system', label: 'gone', detail: 'Folder not found: /work/gone/design-system' },
  ])
  assert.equal(nav.selected, '/work/brand/design-system')
  assert.deepEqual(nav.create, { label: 'New design system' })
  // While the add screen is open, or the system on screen has left the list, no row is selected.
  assert.equal(designNav(entries, {}, null).selected, null)
  assert.equal(designNav(entries, {}, '/work/app/design-system').selected, null)
  // A text longer than the sidebar takes is cut, and a folder whose path is too long for an id has a hash in it.
  const longEntries = railEntries([project('x'.repeat(300)), project('x'.repeat(301))])
  const long = designNav(longEntries, {}, longEntries[1]?.id ?? null)
  assert.equal(doorNavProblem(long), null)
  assert.equal(long.items[0]?.label.length, 200)
  assert.equal(long.selected, long.items[1]?.id)
  assert.equal(pathOfNavId(longEntries, long.items[1]?.id ?? ''), longEntries[1]?.id)
})

test('the door sets its list in the sidebar, and a press on a row or on the create row reaches it', async () => {
  const fake = createFakeFrameHost({ manifest })
  const studio = fake.studio(DOOR)
  assert.ok(studio.nav, 'a door with "sidebar": true has a list')
  await studio.nav.set(designNav(entries, {}, '/work/brand/design-system'))
  assert.deepEqual(
    fake.nav.design?.items.map((item) => item.label),
    ['brand system', 'gone'],
  )
  assert.equal(fake.nav.design?.selected, '/work/brand/design-system')

  const selected: string[] = []
  let created = 0
  const stop = listenToNav(studio, () => entries, { select: (path) => selected.push(path), create: () => (created += 1) })
  fake.selectNavRow('design', '/work/gone/design-system')
  fake.pressNavCreate('design')
  assert.deepEqual(selected, ['/work/gone/design-system'])
  assert.equal(created, 1)
  assert.equal(fake.nav.design?.selected, '/work/gone/design-system', 'the sidebar selects the row that was pressed')
  // Once the door stops listening, a press reaches nothing.
  stop()
  fake.selectNavRow('design', '/work/brand/design-system')
  assert.deepEqual(selected, ['/work/gone/design-system'])
  assert.deepEqual(fake.undeclared, [])
})
