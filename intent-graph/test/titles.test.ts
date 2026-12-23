import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ModuleTextGenerationInput } from '@builddog/extension-sdk'

import { namable, readTitles, titlesKey } from '../extension/src/titles'
import { items, pause, REF, setup, step, turns, until } from './harness'

const LONG = 'I will look at how the phone keeps what somebody types before they send it, in part'
const ON = { appState: { shortTitles: true } }

const answerAll = (input: ModuleTextGenerationInput): string => {
  const asked = JSON.parse(input.prompt) as { n: number }[]
  return JSON.stringify(Object.fromEntries(asked.map(({ n }) => [n, `Title ${n}`])))
}

test('only a finished step with long words is worth a title', () => {
  const steps = [step('a', { said: LONG }), step('b', { said: LONG, state: 'running' }), step('c'), step('d', { said: 'Run the tests.' })]
  assert.deepEqual(namable(steps).map((each) => each.id), ['a'])
})

test('an answer is read as text, and nothing else in it counts', () => {
  assert.deepEqual(readTitles('{"1":"**Find** it","2":7,"3":["x"],"__proto__":"y"}', 4), ['Find it', '', '', ''])
  assert.equal(readTitles('[]', 1), null)
  assert.equal(readTitles('no', 1), null)
})

test('the setting is off by default, and then no model is asked', async () => {
  const at = await setup({ chat: turns(3, LONG) })
  const view = await at.drawn()
  await pause(80)
  assert.equal(at.fake.services.textGeneration.calls.length, 0)
  await view.close()
  at.close()
})

test('one call titles many steps on the person’s own choice of model, and no step is sent twice', async () => {
  const at = await setup({ chat: turns(3, LONG), ...ON })
  at.fake.services.textGeneration.respond(({ input }) => answerAll(input))
  const view = await at.drawn()
  const titled = () => view.shown()?.items.filter((item) => item.key.startsWith('s:')).map((item) => item.title)
  await until(() => titled()?.[0] === 'Title 1')
  assert.deepEqual(titled(), ['Title 1', 'Title 2', 'Title 3'])
  const { calls } = at.fake.services.textGeneration
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.input.cli, undefined)
  assert.equal(calls[0]?.input.model, undefined)
  assert.equal(calls[0]?.input.json, true)
  await until(() => at.fake.services.storage.peek(titlesKey(REF)))
  // The panel is closed and opened again: the titles are read back.
  await view.close()
  await until(() => at.graph?.followed().length === 0)
  const again = await at.drawn()
  await until(() => again.shown()?.items.some((item) => item.title === 'Title 2'))
  await pause(60)
  assert.equal(calls.length, 1)
  // The detail still has the agent's own words.
  await again.selectItem({ type: 'Timeline' }, 's:c1')
  assert.match(String(again.read('/view/detail/words')), /how the phone keeps/u)
  assert.deepEqual(at.fake.undeclared, [])
  await again.close()
  at.close()
})

test('a step that the model gives no title keeps its words, and is not sent again', async () => {
  const at = await setup({ chat: turns(2, LONG), ...ON })
  at.fake.services.textGeneration.respond(() => '{"1":"Only this"}')
  const view = await at.drawn()
  await until(() => view.shown()?.items.some((item) => item.title === 'Only this'))
  at.activity.changeSteps(REF, items({ steps: [step('c3', { turnId: 't2', said: 'Short.' })] }))
  await pause(80)
  assert.equal(at.fake.services.textGeneration.calls.length, 1)
  assert.match(view.shown()?.items.find((item) => item.key === 's:c2')?.title ?? '', /^I will look/u)
  await view.close()
  at.close()
})

test('a model that is busy or fails leaves the agent’s words, and says nothing', async () => {
  for (const code of ['busy', 'failed', 'unavailable'] as const) {
    const at = await setup({ chat: turns(1, LONG), ...ON })
    at.fake.services.textGeneration.respond(() => ({ ok: false, code, message: 'No.' }))
    const view = await at.drawn()
    await until(() => at.fake.services.textGeneration.calls.length === 1)
    await pause(60)
    assert.equal(at.fake.services.textGeneration.calls.length, 1, 'it is not asked again at once')
    assert.match(view.shown()?.items[1]?.title ?? '', /^I will look/u)
    assert.equal(view.shown()?.hasProblem, false)
    await view.close()
    at.close()
  }
})

test('turning the setting on and off changes the open panel', async () => {
  const at = await setup({ chat: turns(1, LONG) })
  at.fake.services.textGeneration.respond(({ input }) => answerAll(input))
  const view = await at.drawn()
  at.fake.setAppState('shortTitles', true)
  await until(() => view.shown()?.items[1]?.title === 'Title 1')
  at.fake.setAppState('shortTitles', false)
  await until(() => view.shown()?.items[1]?.title.startsWith('I will look'))
  await view.close()
  at.close()
})
