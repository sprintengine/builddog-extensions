import assert from 'node:assert/strict'
import { test } from 'node:test'

import { iconOf, lastDrawn, timelineItems } from '../extension/src/items'
import { createLog } from '../extension/src/log'
import { cut, plain } from '../extension/src/text'
import { at, call, items, lane, message, step, turn } from './harness'

const page = (some: Parameters<typeof items>[0], before: number | null = null) => ({ ...items(some), hasMore: before !== null, before })

test('a step is titled with the agent’s words, and says under them what it did', () => {
  const [said, thought, silent] = timelineItems(
    items({
      turns: [turn('t1', { startedAt: at(0) })],
      steps: [
        step('a', { said: '## Next\n\nI **read** `use_draft` and [the store](https://example.com).', thought: 'Hidden', summary: 'Read 2 files', startedAt: at(1), endedAt: at(3) }),
        step('b', { thought: 'It may be the timer.', summary: 'Ran 3 commands', failed: 1, startedAt: at(4) }),
        step('c', { summary: 'Edited app.ts', added: 3, removed: 0, startedAt: at(5) }),
      ],
    }),
  )
  assert.equal(said?.title, 'Next I read use_draft and the store.')
  assert.equal(said?.description, 'Read 2 files')
  assert.equal(said?.startedAt, at(1))
  assert.equal(said?.endedAt, at(3))
  assert.equal(thought?.title, 'It may be the timer.')
  assert.equal(thought?.description, 'Ran 3 commands, 1 failed')
  assert.equal(thought?.state, 'done', 'a step is not failed because a call in it was')
  assert.equal(silent?.title, 'Edited app.ts')
  assert.equal(silent?.description, undefined, 'the summary is not said twice')
  assert.equal(silent?.added, 3)
  assert.equal(silent?.removed, undefined)
})

test('a glyph is of the work that most of the calls did', () => {
  assert.equal(iconOf(step('a', { calls: [call('1'), call('2'), call('3', { kind: 'command' })] })), 'file')
  assert.equal(iconOf(step('a', { calls: [call('1'), call('2', { kind: 'file_edit' })] })), 'edit')
  assert.equal(iconOf(step('a', { calls: [call('1', { kind: 'mcp' })] })), 'extension')
})

test('messages, steps and replies stand in the order that they happened', () => {
  const drawn = timelineItems(
    items({
      turns: [turn('t1', { startedAt: at(0), endedAt: at(20), reply: 'Done.\nIt works now.' })],
      // The clock of the phone that sent the first message is ahead.
      messages: [message('m1', 'Fix it', { at: at(5) }), message('m2', 'And the test', { turnId: null, at: at(11) })],
      steps: [step('a', { startedAt: at(1) }), step('b', { startedAt: at(12) })],
    }),
  )
  assert.deepEqual(drawn.map((item) => item.key), ['m:m1', 's:a', 'm:m2', 's:b', 't:t1'])
  assert.equal(drawn[0]?.kind, 'note')
  assert.equal(drawn[4]?.title, 'Done. It works now.')
  assert.equal(drawn[4]?.description, 'Replied')
})

test('a chat whose agent gives no times keeps its order', () => {
  const drawn = timelineItems(
    items({
      turns: [turn('t1', { reply: 'One' }), turn('t2', { reply: 'Two' })],
      messages: [message('m1', 'First'), message('m2', 'Second', { turnId: 't2' })],
      steps: [step('a'), step('b'), step('c', { turnId: 't2' })],
    }),
  )
  assert.deepEqual(drawn.map((item) => item.key), ['m:m1', 's:a', 's:b', 't:t1', 'm:m2', 's:c', 't:t2'])
})

test('a turn that failed or was stopped says so', () => {
  const [failed, failedWithWords, stopped, stoppedWithWords, steered, running] = timelineItems(
    items({
      turns: [
        turn('t1', { state: 'failed', error: 'Usage limit reached. Try again at 14:00.', startedAt: at(1) }),
        turn('t2', { state: 'failed', reply: 'I was about to', error: 'The connection dropped.', startedAt: at(2) }),
        turn('t3', { state: 'interrupted', startedAt: at(3) }),
        turn('t4', { state: 'interrupted', reply: 'Half a thought', startedAt: at(4) }),
        turn('t5', { state: 'interrupted', steered: true, reply: 'On it', startedAt: at(5) }),
        turn('t6', { state: 'running', thought: 'Now the test', startedAt: at(6) }),
      ],
    }),
  )
  assert.deepEqual([failed?.state, failed?.title], ['failed', 'Usage limit reached. Try again at 14:00.'])
  assert.deepEqual([failedWithWords?.state, failedWithWords?.description], ['failed', 'The connection dropped.'])
  assert.equal(stopped?.title, 'Stopped before it finished')
  assert.deepEqual([stoppedWithWords?.title, stoppedWithWords?.description], ['Half a thought', 'Stopped before it finished'])
  assert.equal(steered?.description, undefined, 'work that the person’s next message joined was not stopped')
  assert.deepEqual([running?.title, running?.state], ['Now the test', 'running'])
})

test('sub-agents are branches, and one inside another is a branch of it', () => {
  const drawn = timelineItems(
    items({
      turns: [turn('t1', { startedAt: at(0), endedAt: at(30), reply: 'Done' })],
      steps: [
        step('a', { startedAt: at(1), calls: [call('L1', { kind: 'subagent' })] }),
        step('b', { laneId: 'L1', startedAt: at(2) }),
        step('c', { laneId: 'L2', startedAt: at(4) }),
        step('d', { startedAt: at(20) }),
      ],
      lanes: [
        lane('L1', { stepId: 'a', name: 'Trace the save path', startedAt: at(1), endedAt: at(9) }),
        lane('L2', { stepId: 'b', parentId: 'L1', kind: 'Explore', state: 'failed', error: 'It ran out of time.', startedAt: at(3) }),
      ],
    }),
  )
  const byKey = new Map(drawn.map((item) => [item.key, item]))
  assert.deepEqual(drawn.map((item) => item.key), ['s:a', 'l:L1', 's:b', 'l:L2', 's:c', 's:d', 't:t1'])
  assert.deepEqual([byKey.get('l:L1')?.kind, byKey.get('l:L1')?.title, byKey.get('l:L1')?.branch], ['branch', 'Trace the save path', undefined])
  assert.equal(byKey.get('s:b')?.branch, 'l:L1')
  assert.equal(byKey.get('l:L2')?.branch, 'l:L1')
  assert.deepEqual([byKey.get('l:L2')?.title, byKey.get('l:L2')?.state, byKey.get('l:L2')?.description], ['Explore', 'failed', 'It ran out of time.'])
  assert.equal(byKey.get('s:c')?.branch, 'l:L2')
  assert.ok(drawn.every((item) => item.state !== 'abandoned'))
})

test('the last item that is drawn is the last of the branch that ends the list', () => {
  const branch = { kind: 'branch' as const, title: 'b' }
  assert.equal(lastDrawn([{ key: 'a', title: 'a' }, { key: 'b', ...branch }, { key: 'c', title: 'c', branch: 'b' }]), 'c')
  assert.equal(lastDrawn([{ key: 'b', ...branch }, { key: 'a', title: 'a' }, { key: 'c', title: 'c', branch: 'b' }]), 'a')
  assert.equal(lastDrawn([]), null)
})

test('a sub-agent from an earlier page is whole once that page is held', () => {
  const log = createLog()
  log.snapshot(page({ lanes: [lane('L1', { turnId: null, state: 'running' })], steps: [step('b', { turnId: null, laneId: 'L1', startedAt: at(50) })] }, 40))
  const [header] = timelineItems(log.read())
  assert.deepEqual([header?.key, header?.title, header?.startedAt], ['l:L1', 'Sub-agent', undefined])

  log.earlier(page({
    turns: [turn('t1', { startedAt: at(0) })],
    steps: [step('a', { startedAt: at(1) })],
    lanes: [lane('L1', { stepId: 'a', name: 'Watch the build', state: 'running', reply: 'Old words', startedAt: at(2) })],
  }))
  assert.equal(log.before(), null)
  assert.deepEqual(timelineItems(log.read()).map((item) => item.key), ['s:a', 'l:L1', 's:b'])
  // The live part of it never says where it began, and what it no longer says is gone.
  log.change(items({ lanes: [lane('L1', { turnId: null, state: 'completed', endedAt: at(60) })] }))
  const held = log.read().lanes[0]
  assert.deepEqual([held?.name, held?.state, held?.stepId, held?.startedAt, held?.reply], ['Watch the build', 'completed', 'a', at(2), undefined])
})

test('a new snapshot replaces everything, the earlier pages too', () => {
  const log = createLog()
  log.snapshot(page({ steps: [step('b')] }, 40))
  log.earlier(page({ steps: [step('a')] }))
  log.snapshot(page({ steps: [step('c')] }, 70))
  assert.deepEqual(log.read().steps.map((each) => each.id), ['c'])
  assert.equal(log.before(), 70)
})

test('words are cut at a word and are never read as anything but text', () => {
  assert.equal(cut('one two three', 9), 'one two…')
  assert.ok(plain('word '.repeat(1_000)).length <= 200)
  assert.equal(plain('- first\n- second\n\n> quoted\n\n```ts\nconst a = 1\n```'), 'first second quoted const a = 1')
  assert.equal(plain('<b>2 * 3 * 4</b> and snake_case_name'), '<b>2 * 3 * 4</b> and snake_case_name')
})
