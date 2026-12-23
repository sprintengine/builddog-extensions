import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DETAIL_MAX, detailOf, ioRoom, openCall } from '../extension/src/detail'
import { changedLines, editDiff } from '../extension/src/diff'
import { measure } from '../extension/src/size'
import { call, items, lane, message, step, turn } from './harness'

const ok = { status: 'ok' as const, cut: false }

test('a step shows its words whole and each call with its files', () => {
  const held = items({
    steps: [
      step('a', {
        said: 'I save the draft **as the chat closes**.',
        summary: 'Edited 3 files',
        calls: [
          call('1', { kind: 'file_edit', summary: 'Edited draft.ts', added: 4, removed: 1, files: [{ path: '/Users/dev/acme/src/draft.ts', added: 4, removed: 1 }] }),
          call('2', { kind: 'file_edit', summary: 'Edited 2 files', files: [{ path: 'src/a.ts', added: 2 }, { path: '/Users/dev/acme/src/b.ts', removed: 3 }] }),
          call('3', { kind: 'command', summary: 'Ran npm test', status: 'error', failed: true }),
        ],
      }),
    ],
  })
  const detail = detailOf(held, 's:a')
  assert.equal(detail?.title, 'Edited 3 files')
  assert.equal(detail?.words, 'I save the draft **as the chat closes**.')
  assert.deepEqual(detail?.calls.map((each) => [each.title, each.line, each.files.map((file) => file.text).join('\n')]), [
    ['Edited draft.ts', '+4 −1', ''],
    ['Edited 2 files', '', 'src/a.ts +2\n…/acme/src/b.ts −3'],
    ['Ran npm test', 'failed', ''],
  ])
})

test('messages, replies and sub-agents show their whole text', () => {
  const held = items({
    messages: [message('m', 'All of it'), message('p', '', { images: 2 })],
    turns: [turn('t', { reply: 'Long reply', replyCut: true }), turn('f', { state: 'failed', error: 'It broke.' })],
    lanes: [lane('l', { name: 'Trace it', reply: 'Found it.' }), lane('r', { state: 'running' })],
  })
  assert.equal(detailOf(held, 'm:m')?.words, 'All of it')
  assert.equal(detailOf(held, 'm:p')?.words, '2 pictures')
  assert.deepEqual([detailOf(held, 't:t')?.words, detailOf(held, 't:t')?.wordsCut], ['Long reply', true])
  assert.equal(detailOf(held, 't:f')?.problem, 'It broke.')
  assert.deepEqual([detailOf(held, 'l:l')?.title, detailOf(held, 'l:l')?.words], ['Trace it', 'Found it.'])
  assert.equal(detailOf(held, 'l:r')?.words, 'It has not reported back yet.')
  assert.deepEqual(['m:m', 'm:p', 't:t', 't:f', 'l:l', 'l:r'].map((key) => [detailOf(held, key)?.item, detailOf(held, key)?.quote]), [
    ['m', 'All of it'], ['p', ''], ['t', 'Long reply'], ['f', ''], ['l', 'Found it.'], ['r', ''],
  ], 'only what somebody wrote is quoted')
  assert.equal(detailOf(held, 's:none'), null)
  assert.equal(detailOf(held, 'nonsense'), null)
})

test('the largest detail fits a view, and says what it leaves out', () => {
  const calls = Array.from({ length: 200 }, (_, index) =>
    call(`call-${index}`, { summary: 'x'.repeat(300), files: Array.from({ length: 100 }, (__, n) => ({ path: `/a/b/${'y'.repeat(80)}/${n}`, added: 1 })) }),
  )
  const held = items({ steps: [step('a', { said: 'word '.repeat(6_000), calls })] })
  const detail = detailOf(held, 's:a', 'call-0')
  assert.ok(detail)
  assert.equal(detail.wordsCut, true)
  assert.match(detail.more, /more calls are not shown here/u)
  const io = openCall(calls[0] as (typeof calls)[0], { ...ok, input: 'i'.repeat(50_000), output: `${'o'.repeat(50_000)}the end` }, ioRoom(detail))
  assert.equal(io.isCut, true)
  assert.ok(io.output.endsWith('the end'), 'the end of an output is where it says what went wrong')
  const whole = detailOf(held, 's:a', 'call-0', io)
  assert.ok(measure(whole) <= DETAIL_MAX, `${measure(whole)}`)
})

test('a long output that is open is cut again as its step gains calls', () => {
  const calls = Array.from({ length: 60 }, (_, index) => call(`call-${index}`, { summary: 'x'.repeat(160) }))
  const heldWith = (count: number) => items({ steps: [step('a', { said: 'I run the tests.', calls: calls.slice(0, count) })] })
  const first = detailOf(heldWith(1), 's:a', 'call-0')
  assert.ok(first)
  const io = openCall(calls[0] as (typeof calls)[0], { ...ok, input: { command: 'npm test' }, output: `${'o'.repeat(50_000)}the end` }, ioRoom(first))
  assert.deepEqual(detailOf(heldWith(1), 's:a', 'call-0', io)?.io, io, 'nothing more is cut while it fits')
  for (const count of [2, 10, 30, 60]) {
    const detail = detailOf(heldWith(count), 's:a', 'call-0', io)
    assert.ok(measure(detail) <= DETAIL_MAX, `${count} calls: ${measure(detail)}`)
    assert.ok(detail?.io.output.endsWith('the end'))
    assert.equal(detail?.io.input, 'npm test')
  }
})

test('an edit is a diff, whichever way its agent words it', () => {
  assert.equal(changedLines('a\nb\nc\n', 'a\nB\nc\n'), ' a\n-b\n+B\n c')
  assert.equal(editDiff({ file_path: 'a.ts', old_string: 'one', new_string: 'two' }), '-one\n+two')
  assert.equal(editDiff({ file_path: 'a.ts', content: 'one\ntwo\n' }), '+one\n+two')
  assert.equal(editDiff({ edits: [{ path: 'a.ts', patch: '@@ -1 +1 @@\n-a\n+b\n' }] }), '+++ a.ts\n@@ -1 +1 @@\n-a\n+b')
  assert.equal(editDiff({ input: '*** Begin Patch\n+x\n*** End Patch' }), '*** Begin Patch\n+x\n*** End Patch')
  assert.equal(editDiff({ file_path: 'a.ts' }), null)
  assert.equal(editDiff({ edits: [{ path: 'a.ts' }] }), null)
})

test('a call shows its input and output as they read best', () => {
  const edit = call('1', { kind: 'file_edit' })
  const change = { old_string: 'a', new_string: 'b' }
  assert.deepEqual([openCall(edit, { ...ok, input: change, output: 'Updated' }, 9_000).input, openCall(edit, { ...ok, input: change, output: 'Updated' }, 9_000).hasOutput], ['-a\n+b', false])
  assert.equal(openCall(edit, { ...ok, status: 'error', input: change, output: 'Not found' }, 9_000).output, 'Not found')
  const run = openCall(call('2', { kind: 'command' }), { ...ok, input: { command: 'npm test', description: 'x' }, output: 'ok\n' }, 9_000)
  assert.deepEqual([run.input, run.inputLanguage, run.output, run.isCut], ['npm test', 'shell', 'ok', false])
  const tool = openCall(call('3', { kind: 'mcp' }), { ...ok, input: { id: 1 }, output: [{ type: 'text', text: 'hello' }] }, 9_000)
  assert.deepEqual([tool.input, tool.inputLanguage, tool.output], ['{\n  "id": 1\n}', 'json', 'hello'])
  const report = openCall(call('5', { kind: 'other' }), { ...ok, input: { message: 'Two uses:\n- a.ts\n- b.ts' }, output: null }, 9_000)
  assert.deepEqual([report.input, report.inputLanguage], ['Two uses:\n- a.ts\n- b.ts', 'text'])
  assert.equal(openCall(call('4'), { ...ok, input: {}, output: null }, 9_000).note, 'This call has nothing to show.')
})
