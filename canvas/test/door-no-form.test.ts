// The door's frame may not submit a form, so a submit event never fires there
// and a dialog that waits for one can never be confirmed.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const DOOR = join(import.meta.dirname, '..', 'extension', 'src', 'door')

test('the door makes no form and listens for no submit', () => {
  for (const file of readdirSync(DOOR).filter((name) => name.endsWith('.ts'))) {
    const source = readFileSync(join(DOOR, file), 'utf8')
    assert.doesNotMatch(source, /h\(\s*'form'|createElement\('form'\)|onSubmit|type: 'submit'/u, file)
  }
})
