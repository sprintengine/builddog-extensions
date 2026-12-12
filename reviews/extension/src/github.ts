// Posting chosen findings to the pull request as one review, through
// BuildDog's GitHub service, as the owner. Only the owner's press in the
// panel posts: no tool does, and BuildDog lets only the person set off a call
// that needs `github:api`.
//
// A finding becomes a line comment when its lines are in one hunk of the pull
// request's diff, on the new side; any other finding goes in the review's
// body, so that a line outside the diff never fails the post.
//
// Posting is safe to retry. Before it posts, the worker records the posting
// with a token, and the review's body carries that token in a hidden comment.
// A retry, or a worker that restarted, looks for a review with the token on
// the pull request first, and never posts the same findings twice.

import { randomUUID } from 'node:crypto'

import type { ModuleGitHubResponse, ModuleGitHubService } from '@builddog/extension-sdk'

import { type Finding, ordered, type Subject } from './model'
import { where } from './prompt'
import type { Reviews } from './reviews'
import { OpError } from './validate'

type PullRequest = Extract<Subject, { kind: 'pull_request' }>

/** At most this many pages of a hundred files, which is as many as GitHub lists for a pull request. */
const FILE_PAGES = 30
/** How long an earlier posting that GitHub does not list yet is given to show up, before it counts as lost. */
const SETTLE_MS = 2 * 60 * 1000
/** At most this many pages of a hundred reviews to look through for an earlier posting. */
const REVIEW_PAGES = 10

const marker = (token: string): string => `<!-- reviews:${token} -->`

/**
 * The lines on the new side of each hunk of a file's patch, by the hunk's
 * number, so that a comment's first and last lines can be checked to be in
 * the same hunk, as GitHub requires.
 */
export function hunkLines(patch: string): Map<number, number> {
  const lines = new Map<number, number>()
  let hunk = -1
  let next = 0
  for (const text of patch.split('\n')) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
    if (header) {
      hunk += 1
      next = Number(header[1])
      continue
    }
    if (hunk < 0 || text.startsWith('-') || text.startsWith('\\')) continue
    lines.set(next, hunk)
    next += 1
  }
  return lines
}

/** The most characters that GitHub takes in a review's body or in one comment. */
const GITHUB_TEXT = 65_536
const CUT = '\n\nThe rest of this text was cut, because GitHub takes no more.'

/**
 * Text with a word joiner after the @ of each name that GitHub would read as
 * a mention, so that posting a finding notifies no one whom a reviewer named.
 * The joiner draws nothing, and the text grows by one character a name.
 */
export function quiet(text: string): string {
  return text.replace(/(?<!\w)@(?=[A-Za-z0-9])/g, '@\u2060')
}

/** Text cut to at most `max` characters, saying that it was cut, and never through a surrogate pair. */
export function fit(text: string, max: number): string {
  if (text.length <= max) return text
  let kept = text.slice(0, max - CUT.length)
  if (/[\uD800-\uDBFF]$/.test(kept)) kept = kept.slice(0, -1)
  return kept + CUT
}

function commentBody(finding: Finding): string {
  const parts = [`**${finding.severity}**: ${finding.title}`, '', finding.detail]
  if (finding.failure) parts.push('', `How it fails: ${finding.failure}`)
  if (finding.suggestion) parts.push('', `Suggestion: ${finding.suggestion}`)
  return parts.join('\n')
}

type Comment = { path: string; line: number; side: 'RIGHT'; start_line?: number; start_side?: 'RIGHT'; body: string }

function plan(findings: readonly Finding[], files: ReadonlyMap<string, Map<number, number>>): { comments: Comment[]; inline: Set<string>; body: string[] } {
  const comments: Comment[] = []
  const inline = new Set<string>()
  const body: string[] = []
  for (const finding of ordered(findings)) {
    const lines = files.get(finding.file)
    const last = finding.endLine ?? finding.line
    const hunk = lines?.get(finding.line)
    if (lines && hunk !== undefined && lines.get(last) === hunk) {
      comments.push({
        path: finding.file,
        line: last,
        side: 'RIGHT',
        ...(last !== finding.line ? { start_line: finding.line, start_side: 'RIGHT' as const } : {}),
        body: fit(quiet(commentBody(finding)), GITHUB_TEXT),
      })
      inline.add(finding.id)
    } else {
      body.push(`### ${where(finding)}`, '', commentBody(finding), '')
    }
  }
  return { comments, inline, body }
}

/** The review's body: a lead line, the findings that are not line comments, and the hidden token. */
function reviewBody(lead: string, token: string, findings: readonly string[]): string {
  // The token goes on after any cut, so that a retry can always find the review.
  const end = `\n${marker(token)}`
  return fit(quiet([lead, '', ...findings].join('\n')), GITHUB_TEXT - end.length) + end
}

const failure = (answer: Extract<ModuleGitHubResponse, { ok: false }>, what: string): OpError =>
  new OpError(answer.code === 'not_signed_in' ? 'not_allowed' : 'unavailable', `GitHub would not ${what}: ${answer.message}`)

export type PostResult = { url?: string; inline: number; inBody: number; already: boolean }

export function createPoster(deps: { github: ModuleGitHubService | null; reviews: Reviews; now(): number }) {
  /** Reviews that are being posted now, so that a second press waits for the first rather than racing it. */
  const posting = new Set<string>()

  const need = (): ModuleGitHubService => {
    if (!deps.github) throw new OpError('unavailable', 'This BuildDog does not let extensions reach GitHub.')
    return deps.github
  }

  const pr = (subject: Subject): PullRequest => {
    if (subject.kind !== 'pull_request') throw new OpError('not_allowed', 'Only a review of a pull request can be posted to it.')
    return subject
  }

  const params = (subject: PullRequest) => ({ owner: subject.owner, repo: subject.repo, number: subject.number })

  /**
   * Looks on the pull request for a review that carries the token: `found`
   * with its address, `absent` when every review was read and none has it, or
   * `unknown` when there were more reviews than Reviews reads. GitHub lists
   * the oldest reviews first, so after the first page it reads back from the
   * last one, where a recent posting is.
   */
  const findPosted = async (github: ModuleGitHubService, subject: PullRequest, token: string): Promise<{ state: 'found'; url?: string } | { state: 'absent' | 'unknown' }> => {
    const read = async (page: number) => {
      const answer = await github.request({ route: '/repos/{owner}/{repo}/pulls/{number}/reviews', params: { ...params(subject), per_page: 100, page } })
      if (!answer.ok) throw failure(answer, 'list the pull request’s reviews')
      const list = Array.isArray(answer.data) ? (answer.data as Array<{ body?: unknown; html_url?: unknown }>) : []
      const found = list.find((each) => typeof each.body === 'string' && each.body.includes(marker(token)))
      return { found, full: list.length >= 100, headers: answer.headers as Record<string, string> | undefined }
    }
    const hit = (found: { html_url?: unknown }) => ({ state: 'found' as const, ...(typeof found.html_url === 'string' ? { url: found.html_url } : {}) })
    const first = await read(1)
    if (first.found) return hit(first.found)
    const last = Number(/<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(first.headers?.link ?? '')?.[1] ?? 0)
    // No link to a last page: one page holds them all, unless the host does not pass GitHub's headers on.
    if (!last) return first.full && !first.headers ? { state: 'unknown' } : { state: 'absent' }
    const lowest = Math.max(2, last - REVIEW_PAGES + 2)
    for (let page = last; page >= lowest; page--) {
      const { found } = await read(page)
      if (found) return hit(found)
    }
    return lowest === 2 ? { state: 'absent' } : { state: 'unknown' }
  }

  const readFiles = async (github: ModuleGitHubService, subject: PullRequest): Promise<Map<string, Map<number, number>>> => {
    const files = new Map<string, Map<number, number>>()
    for (let page = 1; page <= FILE_PAGES; page++) {
      const answer = await github.request({ route: '/repos/{owner}/{repo}/pulls/{number}/files', params: { ...params(subject), per_page: 100, page } })
      if (!answer.ok) throw failure(answer, 'list the pull request’s files')
      const list = Array.isArray(answer.data) ? (answer.data as Array<{ filename?: unknown; patch?: unknown }>) : []
      for (const file of list) {
        if (typeof file.filename === 'string') files.set(file.filename, typeof file.patch === 'string' ? hunkLines(file.patch) : new Map())
      }
      if (list.length < 100) break
    }
    return files
  }

  /** Marks the findings of a posting that landed as posted, with the review's address on the pull request, and forgets the posting. */
  const landed = (root: string, id: string, token: string, url: string | undefined) =>
    deps.reviews.change(root, id, (review) => {
      const at = deps.now()
      const ids = new Set(review.postings?.find((each) => each.token === token)?.findingIds ?? [])
      for (const finding of review.findings) if (ids.has(finding.id)) finding.posted = { at, ...(url ? { url } : {}) }
      review.postings = review.postings?.filter((each) => each.token !== token)
    })

  /** Forgets a posting that is known not to have landed. */
  const lost = (root: string, id: string, token: string) =>
    deps.reviews.change(root, id, (review) => {
      review.postings = review.postings?.filter((each) => each.token !== token)
    })

  /**
   * Records a post of the findings and answers its token, without reaching
   * GitHub for more than whether the owner is signed in. So a press can be
   * answered at once, and the post itself (`finish`) can take as long as a
   * large pull request needs. A second post of the same review is refused
   * until the first one has finished.
   */
  const begin = async (root: string, id: string, findingIds: readonly string[]): Promise<string> => {
    const github = need()
    const key = `${root}\n${id}`
    if (posting.has(key)) throw new OpError('conflict', 'This review is being posted already.')
    posting.add(key)
    try {
      const status = await github.status()
      if (!status.signedIn) throw new OpError('not_allowed', 'Sign in to GitHub in BuildDog first.')
      const review = await deps.reviews.get(root, id)
      pr(review.subject)
      const findings = review.findings.filter((finding) => findingIds.includes(finding.id) && finding.state === 'open' && !finding.posted)
      if (findings.length === 0) throw new OpError('conflict', 'Those findings are posted already.')
      const token = randomUUID()
      await deps.reviews.change(root, id, (stored) => {
        stored.postings = [...(stored.postings ?? []), { token, findingIds: findings.map((finding) => finding.id), at: deps.now() }]
      })
      return token
    } catch (error) {
      posting.delete(key)
      throw error
    }
  }

  /**
   * Posts what `begin` recorded under the token. Earlier postings that were
   * never confirmed are looked for first, since each may have landed: their
   * findings are posted again only once they are known not to have.
   */
  const finish = async (root: string, id: string, token: string): Promise<PostResult> => {
    const github = need()
    const key = `${root}\n${id}`
    posting.add(key)
    let sent = false
    try {
      let review = await deps.reviews.get(root, id)
      const subject = pr(review.subject)
      const mine = new Set(review.postings?.find((each) => each.token === token)?.findingIds ?? [])

      const held = new Set<string>()
      let soon = false
      let already: { url?: string } | undefined
      for (const earlier of review.postings ?? []) {
        if (earlier.token === token) continue
        const found = await findPosted(github, subject, earlier.token)
        if (found.state === 'found') {
          await landed(root, id, earlier.token, found.url)
          already = found
        } else if (found.state === 'absent' && deps.now() - earlier.at >= SETTLE_MS) {
          await lost(root, id, earlier.token)
        } else {
          // It may have landed, or GitHub may not list it yet: its findings wait, and the others can go.
          for (const each of earlier.findingIds) held.add(each)
          if (found.state === 'absent') soon = true
        }
      }
      review = await deps.reviews.get(root, id)

      const findings = review.findings.filter((finding) => mine.has(finding.id) && finding.state === 'open' && !finding.posted && !held.has(finding.id))
      if (findings.length === 0) {
        if ([...mine].some((each) => held.has(each))) {
          throw new OpError(
            'conflict',
            soon
              ? 'An earlier post of these findings may still be reaching GitHub. Try again in a couple of minutes, and Reviews will check for it first.'
              : 'An earlier post of these findings may have reached GitHub, and this pull request has too many reviews for Reviews to check them all, so it will not post them again.',
          )
        }
        if (already) {
          await lost(root, id, token)
          return { ...(already.url ? { url: already.url } : {}), inline: 0, inBody: 0, already: true }
        }
        throw new OpError('conflict', 'Those findings are posted already.')
      }
      // Only the findings that go now stay under the token.
      await deps.reviews.change(root, id, (stored) => {
        for (const each of stored.postings ?? []) if (each.token === token) each.findingIds = findings.map((finding) => finding.id)
      })

      const head = await github.request({ route: '/repos/{owner}/{repo}/pulls/{number}', params: params(subject) })
      if (!head.ok) throw failure(head, 'read the pull request')
      const commit = (head.data as { head?: { sha?: unknown } } | null)?.head?.sha
      if (typeof commit !== 'string') throw new OpError('unavailable', 'GitHub did not say which commit the pull request is at.')
      const planned = plan(findings, await readFiles(github, subject))

      const send = (lead: string, comments: Comment[], inBody: string[]) => {
        sent = true
        return github.request({
          method: 'POST',
          route: '/repos/{owner}/{repo}/pulls/{number}/reviews',
          params: params(subject),
          body: { commit_id: commit, event: 'COMMENT', body: reviewBody(lead, token, inBody), comments },
        })
      }
      const neutral = `Findings from review ${review.id}.`
      let inline = planned.inline
      let answer = await send(planned.body.length > 0 ? 'These findings are on lines outside the diff.' : neutral, planned.comments, planned.body)
      // GitHub refuses the whole review when it cannot place one comment.
      // Nothing was posted then, so every finding goes in the body instead.
      if (!answer.ok && answer.status === 422 && planned.comments.length > 0) {
        inline = new Set()
        answer = await send(
          neutral,
          [],
          ordered(findings).flatMap((finding) => [`### ${where(finding)}`, '', commentBody(finding), '']),
        )
      }
      if (!answer.ok) throw failure(answer, 'post the review')
      const url = (answer.data as { html_url?: unknown } | null)?.html_url
      await landed(root, id, token, typeof url === 'string' ? url : undefined)
      return { ...(typeof url === 'string' ? { url } : {}), inline: inline.size, inBody: findings.length - inline.size, already: false }
    } catch (error) {
      // A post that never reached GitHub is forgotten, so that its findings can go at once next time.
      if (!sent) await lost(root, id, token).catch(() => undefined)
      throw error
    } finally {
      posting.delete(key)
    }
  }

  /** Records a post and posts it, in one: what a caller that can wait for GitHub uses. */
  const post = async (root: string, id: string, findingIds: readonly string[]): Promise<PostResult> => finish(root, id, await begin(root, id, findingIds))

  return { begin, finish, post }
}

export type Poster = ReturnType<typeof createPoster>
