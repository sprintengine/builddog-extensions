// What a review is, as the worker stores it and the panel draws it, and the
// caps that keep each record inside BuildDog's limits.
//
// A review records what to compare, never the diff: a pull request by its
// address, or a branch in a folder against its base. Each reviewer is a chat
// that the extension started, and it reports findings through the MCP tools.

export const SEVERITIES = ['high', 'medium', 'low', 'nit'] as const
export type Severity = (typeof SEVERITIES)[number]

export const VERDICTS = ['approve', 'request_changes'] as const
export type Verdict = (typeof VERDICTS)[number]

/**
 * The reviewer that a review has until the owner chooses others in the panel.
 * The panel shows it and the worker uses it, so both agree on who reviews.
 */
export const DEFAULT_REVIEWER: { readonly cli: string } = { cli: 'claude-code' }

/**
 * The caps. The panel is a surface that the worker owns, and two of
 * BuildDog's limits on one decide them. Every project's list of reviews is in
 * the shared model, which holds at most 448 KiB, so a project keeps at most
 * `reviews` reviews. The open review is in the viewer's own data, which
 * holds at most 32 KiB: its findings' files and titles, a one-line preview
 * of each, and the text of one finding at a time. So a review holds at most
 * `findings` findings, and a file and a title are short enough that their
 * files and titles always fit. When the rest would not fit, the panel lets go
 * of the expanded finding's text first, then of the previews. A test fills a
 * review to every cap while it is open and measures it as BuildDog does.
 */
export const LIMITS = {
  /** Reviews kept per project; the oldest one that is not running goes first. */
  reviews: 50,
  /** Reviews that agents asked for running at once in one project. A chat that asks may have one running. */
  running: 5,
  reviewers: 3,
  findings: 30,
  /** Findings in one review_report call. */
  findingsPerReport: 25,
  /** The JSON size of every finding's text in one review together, which bounds what review_list answers. */
  findingBytes: 200 * 1024,
  file: 200,
  title: 150,
  detail: 4000,
  failure: 1000,
  suggestion: 2000,
  /** The one line that a reviewer finishes with. */
  summary: 300,
  line: 10_000_000,
  url: 300,
  ref: 200,
  id: 128,
} as const

export type Subject =
  | {
      kind: 'pull_request'
      url: string
      owner: string
      repo: string
      number: number
    }
  | {
      kind: 'branch'
      /** The folder that the reviewers read, as BuildDog reported the workspace's. */
      folder: string
      branch: string
      /** The branch to compare against; null when it could not be found, and the reviewer finds it. */
      base: string | null
    }

/** A chat by the ids that BuildDog gave it. */
export type ChatRef = { workspaceId: string; agentId: string }

type ReviewerState = 'starting' | 'running' | 'finished' | 'unfinished' | 'failed'

export type Reviewer = ChatRef & {
  cli: string
  model?: string
  state: ReviewerState
  verdict?: Verdict
  summary?: string
  /** Why the chat could not be started, for a reviewer in `failed`. */
  error?: string
  startedAt: number
  endedAt?: number
}

type FindingState = 'open' | 'dismissed'

export type Finding = {
  id: string
  /** The reviewer's chat. */
  by: string
  file: string
  line: number
  endLine?: number
  severity: Severity
  title: string
  detail: string
  failure?: string
  suggestion?: string
  at: number
  state: FindingState
  /** When the owner sent it to a chat. */
  sentAt?: number
  /** When the owner posted it to the pull request, and the address of the review that it went in, when GitHub said. */
  posted?: { at: number; url?: string }
}

type ReviewState = 'running' | 'finished' | 'stopped'

/** A posting to the pull request that has been asked for, kept until it is known to have landed or failed. */
export type Posting = {
  token: string
  findingIds: string[]
  at: number
}

export type Review = {
  id: string
  subject: Subject
  /** The workspace that the reviewers run in, and where its files are opened. */
  workspaceId: string
  /** The chat that asked for the review, when an agent asked. */
  requester?: ChatRef & { ownChat: boolean }
  reviewers: Reviewer[]
  findings: Finding[]
  state: ReviewState
  createdAt: number
  updatedAt: number
  nextFinding: number
  /** Postings that were asked for and are not known to have landed, so that a retry finds them rather than posting twice. */
  postings?: Posting[]
}

type SeverityCounts = Record<Severity, number>

/** A review's row in the index: what the list of reviews draws, without the findings. */
export type ReviewRow = {
  id: string
  subject: Subject
  workspaceId: string
  /** The agent id of the chat that asked for the review, when an agent asked. */
  requester?: string
  state: ReviewState
  reviewers: Array<Pick<Reviewer, 'agentId' | 'cli' | 'model' | 'state' | 'verdict'>>
  /** Open findings by severity. */
  counts: SeverityCounts
  createdAt: number
  updatedAt: number
}

export type ReviewIndex = { version: 1; next: number; rows: ReviewRow[] }

export const INDEX_KEY = 'reviews'
export const reviewKey = (id: string): string => `review.${id}`
/** The global key that holds the reviewers that the owner chose in the panel, which a review that an agent asks for uses too. */
export const REVIEWERS_KEY = 'reviewers'
/** The global key that holds the agent that the owner last sent findings to in a new chat. */
export const SEND_AGENT_KEY = 'send-agent'

export const emptyIndex = (): ReviewIndex => ({ version: 1, next: 1, rows: [] })

function countsOf(findings: readonly Finding[]): SeverityCounts {
  const counts: SeverityCounts = { high: 0, medium: 0, low: 0, nit: 0 }
  for (const finding of findings) if (finding.state === 'open') counts[finding.severity] += 1
  return counts
}

export function rowOf(review: Review): ReviewRow {
  return {
    id: review.id,
    subject: review.subject,
    workspaceId: review.workspaceId,
    ...(review.requester ? { requester: review.requester.agentId } : {}),
    state: review.state,
    reviewers: review.reviewers.map((reviewer) => ({
      agentId: reviewer.agentId,
      cli: reviewer.cli,
      ...(reviewer.model ? { model: reviewer.model } : {}),
      state: reviewer.state,
      ...(reviewer.verdict ? { verdict: reviewer.verdict } : {}),
    })),
    counts: countsOf(review.findings),
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  }
}

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2, nit: 3 }

/** Findings by severity, then by file, then by line. */
export function ordered(findings: readonly Finding[]): Finding[] {
  return [...findings].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
      a.line - b.line ||
      Number(a.id.slice(1)) - Number(b.id.slice(1)),
  )
}

/** How a subject is named in the list and in chats: `owner/repo#12`, or `branch against base`. */
export function subjectName(subject: Subject): string {
  if (subject.kind === 'pull_request') return `${subject.owner}/${subject.repo}#${subject.number}`
  return subject.base ? `${subject.branch} against ${subject.base}` : subject.branch
}

export const isRunning = (state: ReviewerState): boolean => state === 'starting' || state === 'running'

/** The JSON size of a finding's text. */
export function findingBytes(finding: Pick<Finding, 'file' | 'title' | 'detail' | 'failure' | 'suggestion'>): number {
  return JSON.stringify([finding.file, finding.title, finding.detail, finding.failure ?? '', finding.suggestion ?? '']).length
}

// Format characters draw nothing, so a writer can use them to hide or
// reverse text: bidi controls, zero-width spaces, the byte order mark and the
// tag characters, which can spell out a whole message that no one sees. Every
// one of them goes, together with the rest of the tag block, except the
// zero-width non-joiner and joiner, which some scripts and joined emoji need.
const HIDING = /(?![\u200C\u200D])[\p{Cf}\u{E0000}-\u{E007F}]/gu

/**
 * Text that an agent wrote, made safe to store and draw: control characters
 * and lone halves of a surrogate pair are dropped, because JSON writes each of
 * them six characters long and so they would slip past the caps. Line breaks
 * and tabs stay, and a carriage return becomes a line break.
 */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(HIDING, '')
    .replace(/[^\P{Cc}\n\t]|\p{Cs}/gu, '')
}

/** Text on one line: every run of white space becomes one space. */
export function cleanLine(text: string): string {
  return cleanText(text).replace(/\s+/gu, ' ').trim()
}
