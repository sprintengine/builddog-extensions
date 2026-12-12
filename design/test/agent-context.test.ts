// What an agent is told about a project's design system: the Design section
// is given only in a project that holds `design-system/design-system.json`, and
// it names that folder's absolute path.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { agentContextFor } from '@builddog/extension-sdk/testing'

import { manifest } from './manifest'

const extensionDir = fileURLToPath(new URL('../extension', import.meta.url))

test('a project with a design system is told where it is, and one without is told nothing', () => {
  const project = mkdtempSync(join(tmpdir(), 'design-context-'))
  assert.deepEqual(agentContextFor({ manifest, extensionDir, projectRoot: project }), [])

  // A design-system folder that is not a bundle, such as an app's own tokens, says nothing either.
  mkdirSync(join(project, 'design-system'))
  assert.deepEqual(agentContextFor({ manifest, extensionDir, projectRoot: project }), [])

  writeFileSync(join(project, 'design-system', 'design-system.json'), '{}')
  const [section, ...rest] = agentContextFor({ manifest, extensionDir, projectRoot: project })
  assert.deepEqual(rest, [])
  assert.match(section ?? '', /^## Design\n\n/)
  assert.ok(section?.includes(`\`${join(project, 'design-system')}\``))
  assert.ok(!section?.includes('${match}'))
})
