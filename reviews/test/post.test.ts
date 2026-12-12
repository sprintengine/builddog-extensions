// Posting findings to the pull request: line comments where the diff holds
// the lines, the body for the rest, and never twice.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ModuleGitHubRequest } from '@builddog/extension-sdk'
import { openSurface } from '@builddog/extension-sdk/testing'

import { fit, hunkLines, quiet } from '../extension/src/github'
import { OpError } from '../extension/src/validate'
import { asReviewer, finding, ROOT, setup } from './harness'

const URL = 'https://github.com/example/app/pull/12'
const PR = { kind: 'pull_request' as const, url: URL, owner: 'example', repo: 'app', number: 12 }
const PATCH = ['@@ -10,3 +10,4 @@ export function login() {', ' const a = 1', '-const b = 2', '+const b = 3', '+const c = 4', ' return a', '@@ -40,2 +41,2 @@', ' x', '+y'].join('\n')

test('the lines of a patch are known by hunk, on the new side only', () => {
  assert.deepEqual(
    [...hunkLines(PATCH)],
    [
      [10, 0],
      [11, 0],
      [12, 0],
      [13, 0],
      [41, 1],
      [42, 1],
    ],
  )
})

test('a name that a reviewer wrote with @ gets a word joiner, so that posting it notifies no one', () => {
  assert.equal(quiet('Ask @octo-cat and @org/team-a.'), 'Ask @\u2060octo-cat and @\u2060org/team-a.')
  assert.equal(quiet('@lead first'), '@\u2060lead first')
  // An address is not a mention, and a lone backtick or a fence changes nothing.
  assert.equal(quiet('Mail dev@example.com.'), 'Mail dev@example.com.')
  assert.equal(quiet('a ` b @name'), 'a ` b @\u2060name')
  assert.equal(quiet('```\n@name\n```'), '```\n@\u2060name\n```')
  // Each mention adds one character, however many backticks the text holds.
  const text = `${'`'.repeat(1000)} @a`.repeat(4)
  assert.equal(quiet(text).length, text.length + 4)
})

test('text longer than GitHub takes is cut, and says so', () => {
  assert.equal(fit('short', 100), 'short')
  const cut = fit('x'.repeat(70_000), 65_536)
  assert.equal(cut.length, 65_536)
  assert.match(cut, /The rest of this text was cut, because GitHub takes no more\.$/)
  // A cut never leaves half of a surrogate pair.
  assert.doesNotMatch(fit('😀'.repeat(40_000), 65_536), /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
})

type Bodies = { comments: Array<Record<string, unknown>>; body: string; event: string; commit_id: string }

async function world(options: { postAnswers?: Array<'ok' | 'network' | 'lost' | 'unplaceable'> } = {}) {
  const w = await setup()
  const github = w.fake.services.github
  const posted: Bodies[] = []
  const answers = [...(options.postAnswers ?? [])]
  github.respond('GET', '/repos/{owner}/{repo}/pulls/{number}', { ok: true, data: { head: { sha: 'abc123' } } })
  github.respond('GET', '/repos/{owner}/{repo}/pulls/{number}/files', (request: ModuleGitHubRequest) => ({
    ok: true,
    data: request.params?.page === 1 ? [{ filename: 'src/login.ts', patch: PATCH }, { filename: 'logo.png' }] : [],
  }))
  github.respond('GET', '/repos/{owner}/{repo}/pulls/{number}/reviews', () => ({ ok: true, data: posted.filter((each) => (each as { landed?: boolean }).landed).map((each, i) => ({ body: each.body, html_url: `${URL}#review-${i}` })) }))
  github.respond('POST', '/repos/{owner}/{repo}/pulls/{number}/reviews', (request: ModuleGitHubRequest) => {
    const body = request.body as Bodies
    const answer = answers.shift() ?? 'ok'
    if (answer === 'unplaceable' && body.comments.length > 0) {
      posted.push(body)
      return { ok: false as const, code: 'http_error' as const, status: 422, message: 'Line could not be resolved.' }
    }
    // A network failure before GitHub took the review: nothing landed.
    if (answer === 'lost') return { ok: false as const, code: 'network_error' as const, message: 'The connection dropped.' }
    // A network failure after GitHub took the review: it landed, though the worker never heard.
    posted.push({ ...body, landed: true } as Bodies)
    if (answer === 'network') return { ok: false as const, code: 'network_error' as const, message: 'The connection dropped.' }
    return { ok: true as const, data: { html_url: `${URL}#review-${posted.length - 1}` } }
  })
  await w.reviews.start(ROOT, { workspaceId: 'ws-app', subject: PR, reviewers: [{ cli: 'claude-code' }] })
  await w.call(
    'review_report',
    {
      id: 'r1',
      findings: [
        finding({ title: 'In the diff', line: 12, endLine: 13, severity: 'high' }),
        finding({ title: 'Outside the diff', line: 400 }),
        finding({ title: 'In another file', file: 'src/other.ts', line: 1, severity: 'nit', detail: 'Ask @maintainer about it.' }),
      ],
    },
    asReviewer(w.review()),
  )
  const view = await openSurface(w.fake, { panelId: 'reviews', workspaceId: 'ws-app' })
  await view.press({ type: 'ListItem', label: 'example/app#12' })
  /** A post as the owner's press makes it, answered as the panel's refusal or the poster's result. */
  const post = async (findingIds: string[], id = 'r1') => {
    try {
      return { ok: true as const, result: await w.worker.poster.post(ROOT, id, findingIds) }
    } catch (error) {
      if (error instanceof OpError) return { ok: false as const, message: error.message }
      throw error
    }
  }
  return { ...w, view, github, posted, post }
}

test("the owner's press posts one review: a line comment where the diff holds the lines, the body for the rest", async () => {
  const { view, posted, review, github } = await world()
  await view.press({ type: 'Button', text: 'Post all 3 to the pull request' })
  await view.settled()
  assert.equal(posted.length, 1)
  const [sent] = posted
  assert.ok(sent)
  assert.equal(sent.event, 'COMMENT')
  assert.equal(sent.commit_id, 'abc123')
  assert.deepEqual(sent.comments, [
    {
      path: 'src/login.ts',
      line: 13,
      side: 'RIGHT',
      start_line: 12,
      start_side: 'RIGHT',
      body: '**high**: In the diff\n\nThe handler is bound on every render.',
    },
  ])
  assert.match(sent.body, /### src\/login\.ts:400\n\n\*\*medium\*\*: Outside the diff/)
  assert.match(sent.body, /### src\/other\.ts:1\n\n\*\*nit\*\*: In another file\n\nAsk @\u2060maintainer about it\./)
  assert.match(sent.body, /<!-- reviews:[0-9a-f-]{36} -->$/)
  assert.ok(review().findings.every((each) => each.posted))
  assert.deepEqual(review().postings, [])
  // Each Posted links to the review on the pull request that the finding went in.
  assert.deepEqual(
    view.findAll({ type: 'Link', text: 'Posted' }).map((link) => link.props.href),
    [`${URL}#review-0`, `${URL}#review-0`, `${URL}#review-0`],
  )
  assert.equal(view.find({ type: 'Badge', text: 'Posted' }), null)
  assert.equal(review().findings[0]?.posted?.url, `${URL}#review-0`)
  assert.equal(view.find({ type: 'Button', text: /Post / }), null)
  assert.ok(github.requests.every((request) => request.method !== 'DELETE'))
  assert.deepEqual(view.errors, [])
  await view.close()
})

test('a double press of Post posts the chosen finding once, and never the ones that nobody chose', async () => {
  const { view, posted, review } = await world()
  await view.toggle({ type: 'Checkbox', label: 'In the diff' })
  await view.settled()
  const button = { type: 'Button', text: 'Post 1 to the pull request' } as const
  await Promise.all([view.press(button), view.press(button)])
  await view.settled()
  assert.equal(posted.length, 1, 'one review on the pull request, not two')
  assert.deepEqual(
    review().findings.map((each) => [each.title, Boolean(each.posted)]),
    [
      ['In the diff', true],
      ['Outside the diff', false],
      ['In another file', false],
    ],
  )
  assert.equal(view.refusals.length, 1)
  await view.close()
})

test("a post is answered at once, and reaches GitHub after the press, as the worker's own work", async () => {
  const w = await world()
  const held = w.hold('request')
  const pressing = w.view.press({ type: 'Button', text: 'Post all 3 to the pull request' })
  await held.reached
  const late = new Promise<'held'>((resolve) => setTimeout(() => resolve('held'), 2000))
  assert.equal(await Promise.race([pressing.then(() => 'answered' as const), late]), 'answered', 'the press does not wait for GitHub')
  assert.equal(w.posted.length, 0)
  assert.equal(w.review().postings?.length, 1, 'the post is recorded before the press is answered')
  held.release()
  await w.settle()
  await w.view.settled()
  assert.equal(w.posted.length, 1)
  assert.ok(w.review().findings.every((each) => each.posted))
  assert.deepEqual(w.view.refusals, [])
  await w.view.close()
})

test('a post whose redraw throws still reaches GitHub, and leaves the review free to post again', async () => {
  const w = await world()
  await w.view.toggle({ type: 'Checkbox', label: 'In the diff' })
  await w.view.settled()
  const broken = w.breakRedrawsAfter(w.worker.poster, 'begin')
  await w.view.press({ type: 'Button', text: 'Post 1 to the pull request' })
  broken.heal()
  await w.settle()
  await w.view.settled()
  assert.equal(w.posted.length, 1)
  assert.deepEqual(
    w.view.refusals.map((each) => each.sentence),
    ['The extension could not do this.'],
  )
  // The review is not left locked for posting, so the rest can be posted. Opening it again draws it afresh.
  await w.view.press({ type: 'ListItem', label: 'example/app#12' })
  await w.view.press({ type: 'Button', text: 'Post all 2 to the pull request' })
  await w.settle()
  await w.view.settled()
  assert.equal(w.posted.length, 2)
  assert.equal(w.view.refusals.length, 1)
  await w.view.close()
})

test('a post that failed without a word is looked for before it is retried, and is never posted twice', async () => {
  const { view, posted, review, reviews, post } = await world({ postAnswers: ['network'] })
  await view.toggle({ type: 'Checkbox', label: 'In the diff' })
  await view.press({ type: 'Button', text: 'Post 1 to the pull request' })
  await view.settled()
  assert.equal(posted.length, 1)
  assert.equal(review().postings?.length, 1, 'the posting is kept until it is known to have landed')
  assert.equal(review().findings[0]?.posted, undefined)
  // The owner presses again: the review is found on the pull request, and nothing is posted.
  const answer = await post(['f1'])
  assert.ok(answer.ok)
  assert.equal((answer.result as { already: boolean }).already, true)
  assert.equal(posted.length, 1)
  assert.ok(review().findings[0]?.posted)
  assert.deepEqual(review().postings, [])
  // Posting it again is refused rather than repeated.
  const again = await post(['f1'])
  assert.equal(again.ok, false)
  assert.equal(posted.length, 1)
  await reviews.idle()
  await view.close()
})

test('a post that GitHub does not list yet is not posted again until two minutes have passed', async () => {
  const w = await world({ postAnswers: ['lost'] })
  const { view, posted, review, reviews, advance } = w
  const post = () => w.post(['f1'])
  assert.equal((await post()).ok, false)
  const token = review().postings?.[0]?.token
  assert.ok(token)
  const soon = await post()
  assert.equal(soon.ok, false)
  assert.match(soon.ok ? '' : soon.message, /Try again in a couple of minutes/)
  assert.equal(review().postings?.[0]?.token, token, 'the posting is kept while it may still land')
  advance(2 * 60 * 1000)
  const later = await post()
  assert.ok(later.ok)
  assert.equal(posted.length, 1)
  assert.ok(review().findings[0]?.posted)
  await reviews.idle()
  await view.close()
})

/** A pull request with 50 pages of other reviews, the posting with `token` on page `at`, if any. */
const manyReviews = (token: () => string | undefined, at?: number) => (request: ModuleGitHubRequest) => {
  const page = Number(request.params?.page)
  const data = Array.from({ length: 100 }, (_, i) => ({ body: page === at && i === 99 ? `Findings.\n<!-- reviews:${token()} -->` : 'Looks good.', html_url: `${URL}#review-p${page}-${i}` }))
  return { ok: true as const, data, headers: { link: `<https://api.github.com/repositories/1/pulls/12/reviews?per_page=100&page=${page + 1}>; rel="next", <https://api.github.com/repositories/1/pulls/12/reviews?per_page=100&page=50>; rel="last"` } }
}

test('an earlier post that may have landed among more reviews than Reviews reads holds back only its own findings', async () => {
  const { view, posted, review, reviews, advance, github, post } = await world({ postAnswers: ['lost'] })
  assert.equal((await post(['f1'])).ok, false)
  github.respond('GET', '/repos/{owner}/{repo}/pulls/{number}/reviews', manyReviews(() => undefined))
  advance(60 * 60 * 1000)
  const both = await post(['f1', 'f2'])
  assert.ok(both.ok)
  assert.equal(posted.length, 1)
  assert.match(posted[0]?.body ?? '', /Outside the diff/)
  assert.deepEqual(
    review().findings.map((each) => Boolean(each.posted)),
    [false, true, false],
  )
  const again = await post(['f1'])
  assert.equal(again.ok, false)
  assert.match(again.ok ? '' : again.message, /too many reviews for Reviews to check them all/)
  assert.equal(review().postings?.length, 1)
  await reviews.idle()
  await view.close()
})

test('the search for an earlier post reads the newest reviews first', async () => {
  const w = await world({ postAnswers: ['lost'] })
  const { view, posted, review, reviews, advance, github } = w
  const post = () => w.post(['f1'])
  assert.equal((await post()).ok, false)
  const token = review().postings?.[0]?.token
  github.respond('GET', '/repos/{owner}/{repo}/pulls/{number}/reviews', manyReviews(() => token, 50))
  advance(60 * 60 * 1000)
  const before = github.requests.length
  const again = await post()
  assert.ok(again.ok)
  assert.equal((again.result as { already: boolean }).already, true)
  assert.equal(posted.length, 0)
  assert.deepEqual(
    github.requests.slice(before).filter((request) => request.route.endsWith('/reviews')).map((request) => request.params?.page),
    [1, 50],
  )
  await reviews.idle()
  await view.close()
})

test('when GitHub cannot place a line comment, every finding goes in the body instead of failing', async () => {
  const { view, posted, review } = await world({ postAnswers: ['unplaceable'] })
  await view.press({ type: 'Button', text: 'Post all 3 to the pull request' })
  await view.settled()
  assert.equal(posted.length, 2)
  assert.deepEqual(posted[1]?.comments, [])
  assert.match(posted[1]?.body ?? '', /### src\/login\.ts:12-13/)
  // Every finding is in the body now, so the body does not say that they are outside the diff.
  assert.ok(posted[1]?.body.startsWith('Findings from review r1.\n'))
  assert.doesNotMatch(posted[1]?.body ?? '', /outside the diff/)
  assert.ok(review().findings.every((each) => each.posted))
  await view.close()
})

test('a review of a branch has nothing to post to, and signed out of GitHub nothing is posted', async () => {
  const w = await world()
  w.github.setSignedIn(false)
  const refused = await w.post(['f1'])
  assert.equal(refused.ok, false)
  assert.match(refused.ok ? '' : refused.message, /Sign in to GitHub/)
  assert.equal(w.posted.length, 0)
  await w.reviews.start(ROOT, { workspaceId: 'ws-app', subject: { kind: 'branch', folder: ROOT, branch: 'main', base: null }, reviewers: [{ cli: 'codex' }] })
  await w.call('review_report', { id: 'r2', findings: [finding()] }, asReviewer(w.review('r2')))
  w.github.setSignedIn(true)
  const branch = await w.post(['f1'], 'r2')
  assert.equal(branch.ok, false)
  assert.match(branch.ok ? '' : branch.message, /Only a review of a pull request/)
  await w.settle()
  await w.view.press({ type: 'ListItem', label: 'main' })
  assert.equal(w.view.find({ type: 'Button', text: /to the pull request/ }), null)
  // No agent can post: no tool reaches GitHub.
  assert.ok(w.fake.tools.list().every((tool) => !/post/.test(tool.name)))
  await w.view.close()
})
