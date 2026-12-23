import assert from 'node:assert/strict'
import { test } from 'node:test'

import { KNOWN } from './known'
import { at, call, items, lane, message, pause, REF, setup, step, T0, turn, turns, until } from './harness'

test('the panel shows the chat’s steps, follows them, and opens with nothing selected', async () => {
  const its = await setup({ chat: turns(2) })
  const view = await its.drawn()
  assert.deepEqual(view.shown()?.items.map((item) => item.title), [
    'Check part 1', 'I look at part 1.', 'Part 1 is fine.', 'Check part 2', 'I look at part 2.', 'Part 2 is fine.',
  ])
  assert.equal(view.timeline()?.props.follow, true)
  await pause(40)
  assert.equal(view.read('/view/item'), '')
  assert.equal(view.read('/view/open'), false, 'nothing opens by itself')
  assert.equal(view.find({ type: 'Select' }), null, 'one chat needs no choice')
  assert.equal(view.find({ text: 'Show earlier' }), null)
  assert.deepEqual([view.errors, view.warnings, its.fake.undeclared], [[], [], []])
  await view.close()
  its.close()
})

test('what the agent does next joins the timeline as it happens', async () => {
  const its = await setup({ chat: turns(1) })
  const view = await its.drawn()
  const running = { turnId: 't2', startedAt: at(21), said: 'I run the tests.', summary: 'Running npm test', state: 'running' as const }
  its.activity.changeSteps(REF, items({ turns: [turn('t2', { state: 'running', startedAt: at(20) })], messages: [message('m2', 'Go on', { turnId: 't2', at: at(20) })], steps: [step('c2', running)] }))
  await until(() => view.shown()?.items.at(-1)?.key === 's:c2')
  assert.equal(view.shown()?.items.at(-1)?.state, 'running')
  its.activity.changeSteps(REF, items({ steps: [step('c2', { ...running, state: 'done', summary: 'Ran npm test', failed: 1, endedAt: at(25) })] }))
  await until(() => view.shown()?.items.at(-1)?.state === 'done')
  assert.equal(view.shown()?.items.at(-1)?.description, 'Ran npm test, 1 failed')
  assert.equal(view.shown()?.items.length, 5)
  await view.close()
  its.close()
})

test('a chat is followed only while somebody has the panel open', async () => {
  const its = await setup({ chat: turns(1) })
  assert.deepEqual(its.graph?.followed(), [])
  const one = await its.drawn()
  const two = await its.drawn()
  await one.close()
  await pause(120)
  assert.deepEqual(its.graph?.followed(), ['chat-1'])
  // A connection that drops and comes back in a moment finds the chat still followed.
  await two.close()
  await pause(20)
  assert.deepEqual(its.graph?.followed(), ['chat-1'])
  const again = await its.drawn()
  await pause(120)
  assert.deepEqual(its.graph?.followed(), ['chat-1'])
  await again.close()
  await until(() => its.graph?.followed().length === 0, 'the follow to end')
  its.close()
})

test('earlier turns are loaded above, until there are none', async () => {
  const its = await setup({ chat: turns(25) })
  const view = await its.drawn()
  assert.equal(view.shown()?.items.length, 30)
  await view.press({ role: 'button', text: 'Show earlier' })
  await until(() => view.shown()?.items.length === 60)
  assert.equal(view.shown()?.items[0]?.title, 'Check part 6')
  await view.press({ role: 'button', text: 'Show earlier' })
  await until(() => view.shown()?.items.length === 75)
  await view.settled()
  assert.equal(view.find({ text: 'Show earlier' }), null)
  await view.close()
  its.close()
})

test('a chat too long for the panel keeps its newest steps, and earlier ones take their place', async () => {
  const its = await setup({ chat: turns(60, 'long words '.repeat(20)), worker: { itemsRoom: 12_000 } })
  const view = await its.drawn()
  assert.equal(view.shown()?.items.at(-1)?.key, 't:t60')
  const first = view.shown()?.items[0]?.key
  await view.press({ role: 'button', text: 'Show earlier' })
  await until(() => view.shown()?.items[0]?.key !== first)
  for (let presses = 0; presses < 12 && view.find({ text: 'Show earlier' }); presses += 1) {
    const before = view.shown()?.items[0]?.key
    await view.press({ role: 'button', text: 'Show earlier' })
    await until(() => view.shown()?.items[0]?.key !== before)
    await view.settled()
  }
  assert.equal(view.shown()?.items[0]?.key, 'm:m1')
  await view.press({ role: 'button', text: 'Show the latest' })
  await until(() => view.shown()?.items.at(-1)?.key === 't:t60')
  assert.deepEqual([view.errors, view.refusals], [[], []])
  await view.close()
  its.close()
})

test('a chat of the largest size stays within what a panel may send', async () => {
  const its = await setup({ chat: { ...turns(5), steps: Array.from({ length: 3_000 }, (_, n) => step(`c${n}`, { turnId: 't5', said: 'many words '.repeat(60), startedAt: at(52 + n) })) } })
  const view = await its.drawn()
  assert.ok((view.shown()?.items.length ?? 0) > 400)
  assert.deepEqual([view.errors, view.warnings], [[], []])
  await view.close()
  its.close()
})

test('several chats are offered, the most recently active first, and each viewer chooses its own', async () => {
  const its = await setup({ chat: turns(1) })
  its.activity.addChat({ workspaceId: 'ws-app', agentId: 'chat-2', title: 'Name the errors', updatedAt: at(500) })
  its.activity.setSteps({ workspaceId: 'ws-app', agentId: 'chat-2' }, turns(2))
  const one = await its.drawn()
  const two = await its.drawn()
  assert.equal(one.read('/view/chat'), 'chat-2')
  await one.select({ type: 'Select' }, 'chat-1')
  await until(() => one.read('/view/chat') === 'chat-1' && one.shown()?.drawn)
  assert.equal(one.shown()?.items.length, 3)
  assert.equal(two.read('/view/chat'), 'chat-2')
  assert.deepEqual(its.graph?.followed().sort(), ['chat-1', 'chat-2'])
  await one.close()
  await until(() => its.graph?.followed().length === 1, 'the chat that nobody looks at to be let go')
  await two.close()
  its.close()
})

test('the panel shows the chat that it was opened beside, and the most recent one when it cannot tell', async () => {
  const its = await setup({ chat: turns(1) })
  its.activity.addChat({ workspaceId: 'ws-app', agentId: 'chat-2', title: 'Name the errors', updatedAt: at(500) })
  its.activity.setSteps({ workspaceId: 'ws-app', agentId: 'chat-2' }, turns(2))
  const beside = await its.drawn({ agentId: 'chat-1' })
  const unknown = await its.drawn({ agentId: 'gone' })
  assert.deepEqual([beside.read('/view/chat'), unknown.read('/view/chat')], ['chat-1', 'chat-2'])
  await beside.select({ type: 'Select' }, 'chat-2')
  await its.fake.events.fire('agent.status.changed', { workspaceId: 'ws-app', agentId: 'chat-1', where: 'chat', terminalId: null, title: 'Drafts vanish', state: 'working', failed: false, receivedAt: T0 })
  await beside.settled()
  assert.equal(beside.read('/view/chat'), 'chat-2', 'the choice of the person stays')
  await beside.close()
  await unknown.close()
  its.close()
})

test('a pressed step shows its words and calls, and an opened call its input and output', async () => {
  const its = await setup({
    chat: {
      turns: [turn('t1', { startedAt: at(0), state: 'running' })],
      steps: [step('c1', { said: 'I keep the draft.', summary: 'Edited 2 files', calls: [call('c1', { kind: 'file_edit', summary: 'Edited draft.ts' }), call('c2', { kind: 'command', summary: 'Ran npm test' })] })],
    },
  })
  its.activity.setStepDetail(REF, 'c1', { input: { old_string: 'cancel()', new_string: 'flush()' }, output: 'ok', status: 'ok', cut: false })
  const view = await its.drawn()
  await view.selectItem({ type: 'Timeline' }, 's:c1')
  assert.equal(view.read('/view/open'), true)
  assert.ok(view.find({ type: 'Markdown' }))
  await view.toggle({ label: 'Edited draft.ts' })
  assert.equal(view.find({ type: 'CodeView' })?.props.code, '-cancel()\n+flush()')
  assert.equal(view.find({ type: 'CodeView' })?.props.language, 'diff')
  // Another call opens in its place, and one that nothing was kept of says so.
  await view.toggle({ label: 'Ran npm test' })
  assert.deepEqual((view.read('/view/detail/calls') as { open: boolean }[]).map((each) => each.open), [false, true])
  assert.ok(view.find({ text: 'Nothing was kept of this call.' }))
  // The step gains a call while it is open.
  its.activity.changeSteps(REF, items({ steps: [step('c1', { said: 'I keep the draft.', summary: 'Edited 3 files', calls: [call('c1'), call('c2'), call('c3', { summary: 'Read notes.md' })] })] }))
  await until(() => (view.read('/view/detail/calls') as unknown[]).length === 3)
  await view.dismiss({ type: 'Drawer' })
  assert.deepEqual([view.read('/view/open'), view.read('/view/item')], [false, ''])
  // The same step opens again.
  await view.selectItem({ type: 'Timeline' }, 's:c1')
  assert.equal(view.read('/view/open'), true)
  assert.deepEqual([view.errors, view.warnings, view.refusals], [[], [], []])
  await view.close()
  its.close()
})

test('a call that is opened while it runs shows its output once it ends', async () => {
  const running = [call('c1', { kind: 'command', summary: 'Ran npm test', status: 'running' }), call('c2', { kind: 'command', summary: 'Ran npm run lint', status: 'running' })]
  let asked = 0
  let hold: Promise<void> | undefined
  const its = await setup({
    chat: { turns: [turn('t1', { startedAt: T0, state: 'running' })], steps: [step('c1', { state: 'running', calls: running })] },
    beforeDetail: () => {
      asked += 1
      return hold
    },
  })
  const input = { command: 'npm test' }
  const kept = (id: string, output: string) => its.activity.setStepDetail(REF, id, { input, output, status: 'ok', cut: false })
  const ends = (count: number) =>
    its.activity.changeSteps(REF, items({ steps: [step('c1', { state: 'running', calls: running.map((each, index) => (index < count ? { ...each, status: 'ok' } : each)) })] }))
  kept('c1', '')
  kept('c2', '')
  const view = await its.drawn()
  await view.selectItem({ type: 'Timeline' }, 's:c1')
  await view.toggle({ label: 'Ran npm test' })
  assert.deepEqual([view.read('/view/detail/io/input'), view.read('/view/detail/io/hasOutput')], ['npm test', false])
  kept('c1', '40 tests pass')
  ends(1)
  await until(() => view.read('/view/detail/io/output') === '40 tests pass', 'the output')

  // The second read of a call answers late, after the person closed the item and opened another call.
  await view.toggle({ label: 'Ran npm run lint' })
  let answer = () => {}
  hold = new Promise((resolve) => (answer = resolve))
  asked = 0
  kept('c2', 'no problems')
  ends(2)
  await until(() => asked === 1, 'the second read')
  hold = undefined
  await view.dismiss({ type: 'Drawer' })
  await view.selectItem({ type: 'Timeline' }, 's:c1')
  await view.toggle({ label: 'Ran npm test' })
  answer()
  await pause(40)
  assert.deepEqual([view.read('/view/open'), view.read('/view/detail/io/output'), asked], [true, '40 tests pass', 2])
  assert.deepEqual([view.errors, view.warnings, view.refusals], [[], [], []])
  await view.close()
  its.close()
})

test('a long output stays readable in a step with many calls, and as the step gains them', async () => {
  const calls = Array.from({ length: 30 }, (_, index) => call(`c${index}`, { kind: 'command', summary: `Ran part ${index}` }))
  const stepOf = (count: number) => step('c0', { summary: 'Ran the tests', calls: calls.slice(0, count) })
  // What is drawn is counted as JSON, where a quote and a backslash take two characters each.
  for (const [text, before] of [['plain text ', 30], ['plain text ', 1], ['"\\', 30], ['"\\', 1]] as const) {
    const its = await setup({ chat: { turns: [turn('t1', { startedAt: T0, state: 'running' })], steps: [stepOf(before)] } })
    its.activity.setStepDetail(REF, 'c0', { input: { command: 'npm test' }, output: text.repeat(50_000), status: 'ok', cut: false })
    const view = await its.drawn()
    await view.selectItem({ type: 'Timeline' }, 's:c0')
    await view.toggle({ label: 'Ran part 0' })
    its.activity.changeSteps(REF, items({ steps: [stepOf(30)] }))
    await until(() => (view.read('/view/detail/calls') as unknown[]).length === 30, 'every call')
    await view.settled()
    assert.deepEqual([view.errors, view.warnings], [[], []], `${before} calls at first`)
    assert.ok(view.timeline(), 'the timeline is still drawn')
    assert.equal(view.findAll({ type: 'CodeView' }).length, 2, 'only the open call holds its input and output')
    await view.close()
    its.close()
  }
})

test('an open item is shown in the chat, and quoted there however long it is', async () => {
  const its = await setup({
    chat: {
      turns: [turn('t1', { startedAt: T0 })],
      messages: [message('m1', '', { images: 1, at: at(1) })],
      steps: [
        step('c1', { said: 'I keep the draft.', summary: 'Edited 2 files', startedAt: at(2) }),
        step('c2', { said: 'many words '.repeat(2_000), summary: 'Read 1 file', startedAt: at(3) }),
        step('c3', { said: '草稿在离开时保存。'.repeat(1_500), summary: 'Read 1 file', startedAt: at(4) }),
        step('c4', { said: '🐶'.repeat(8_000), summary: 'Read 1 file', startedAt: at(5) }),
      ],
    },
  })
  const view = await its.drawn()
  for (const id of ['c1', 'c2', 'c3', 'c4']) {
    await view.selectItem({ type: 'Timeline' }, `s:${id}`)
    await view.press({ role: 'button', text: 'Show in chat' })
    await view.press({ role: 'button', text: 'Quote' })
  }
  assert.deepEqual(view.openedChats, ['c1', 'c2', 'c3', 'c4'].map((item) => ({ id: 'chat-1', workspaceId: 'ws-app', item })))
  assert.deepEqual(view.chatQuotes[0], { id: 'chat-1', workspaceId: 'ws-app', text: 'I keep the draft.\n\nEdited 2 files' })
  assert.equal(view.chatQuotes.length, 4)
  assert.ok(view.chatQuotes.slice(1).every(({ text }) => text.length > 3_000 && text.endsWith('…\n\nRead 1 file')))
  await view.selectItem({ type: 'Timeline' }, 'm:m1')
  assert.ok(view.find({ role: 'button', text: 'Show in chat' }))
  assert.equal(view.find({ role: 'button', text: 'Quote' }), null, 'a picture has no words to quote')
  assert.deepEqual([view.errors, view.warnings, view.refusals], [[], [], []])
  await view.close()
  its.close()
})

test('a sub-agent opens to what it came back with', async () => {
  const its = await setup({ chat: { turns: [turn('t1', { startedAt: T0 })], steps: [step('c1')], lanes: [lane('L', { stepId: 'c1', name: 'Trace the save path', reply: 'Leaving cancels the save.' })] } })
  const view = await its.drawn()
  await view.selectItem({ type: 'Timeline' }, 'l:L')
  assert.equal(view.read('/view/detail/title'), 'Trace the save path')
  assert.equal(view.read('/view/detail/words'), 'Leaving cancels the save.')
  await view.close()
  its.close()
})

test('a workspace with no chat says so, and shows a chat that starts', async () => {
  const its = await setup({ chat: null })
  const view = await its.open()
  await until(() => view.find({ label: 'No chat here yet' }))
  its.activity.addChat({ ...REF, title: 'New' })
  await its.fake.events.fire('agent.status.changed', { workspaceId: 'ws-app', agentId: 'chat-1', where: 'chat', terminalId: null, title: 'New', state: 'working', failed: false, receivedAt: T0 })
  await until(() => view.find({ label: 'Nothing done yet' }))
  its.activity.setSteps(REF, turns(1))
  await until(() => view.shown()?.drawn)
  await view.close()
  its.close()
})

test('a BuildDog that keeps no steps is asked to update', async () => {
  const its = await setup({ capabilities: KNOWN.filter((name) => name !== 'activity-steps') })
  const view = await its.open()
  assert.ok(view.find({ label: 'This needs a newer BuildDog' }))
  assert.deepEqual(its.graph?.followed(), [])
  await view.close()
  its.close()
})

test('a device that may not read chats is sent nothing, and one that may only look can use the panel', async () => {
  const its = await setup({ chat: turns(12) })
  await its.drawn()
  await assert.rejects(its.open({ invoker: { clientId: 'phone-1', deviceName: 'A phone', grants: ['extension:read'] } }), /A phone may not read the chats/u)
  const phone = await its.drawn({ invoker: { clientId: 'phone-2', deviceName: 'A phone', grants: ['extension:read', 'conversation:read'] } })
  await phone.press({ role: 'button', text: 'Show earlier' })
  await until(() => phone.shown()?.items.length === 36)
  await phone.selectItem({ type: 'Timeline' }, 's:c12')
  assert.equal(phone.read('/view/open'), true)
  assert.deepEqual(phone.refusals, [])
  await phone.close()
  its.close()
})
