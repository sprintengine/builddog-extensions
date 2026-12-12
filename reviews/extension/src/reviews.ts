// What a review does: it is started with its reviewers, it takes their
// findings and verdicts, it hears when a reviewer's chat ends, and it does
// what the owner decides about each finding.
//
// Every change to a project's reviews runs inside the project's lock, so two
// reviewers who report at once both land. Starting the reviewers' chats runs
// outside it, because a chat takes a while to start; a reviewer's tool call
// that arrives before its chat is recorded waits for the start to finish.

import { AsyncResource } from 'node:async_hooks'

import type { ModuleConversationService, ModuleStorageService, ModuleWorkspaceGitInfoResult } from '@builddog/extension-sdk'

import { createKeyedLock } from './lock'
import {
  type ChatRef,
  DEFAULT_REVIEWER,
  type Finding,
  findingBytes,
  isRunning,
  LIMITS,
  REVIEWERS_KEY,
  type Review,
  type Reviewer,
  type ReviewIndex,
  type ReviewRow,
  type Subject,
  type Verdict,
} from './model'
import type { Projects } from './projects'
import { reviewerName, reviewerPrompt, sendPrompt } from './prompt'
import { createReviewStore, type ReviewStore } from './store'
import { type AgentChoice, branchToReview, type FindingInput, OpError } from './validate'

/** Who called a tool, as BuildDog's gateway said. Only a verified caller's ids are trusted. */
export type Caller = { verified: boolean; workspaceId?: string; agentId?: string }

type ReviewsDeps = {
  storage: ModuleStorageService
  projects: Projects
  /** The extension's own chats; null on a BuildDog that offers none. */
  chats: ModuleConversationService | null
  gitInfo(workspaceId: string): Promise<ModuleWorkspaceGitInfoResult>
  /** The branch that a folder's branches are compared with by default, such as `origin/main`, or null. */
  defaultBase(folder: string): Promise<string | null>
  now(): number
  /** Tells the open panels that a project's reviews changed. */
  changed(root: string): void
  log(message: string): void
  /** How long a send to a busy chat waits to hear a refusal before it counts as delivered (ms). */
  sendWait?: number
  /** How long a press waits for a chat that it starts, a reviewer's or a fix chat, before it is answered (ms). */
  startBound?: number
  /** How long a request waits for the project's reviews that are starting (ms). */
  startWait?: number
  /** How long before Reviews looks again at a reviewer's chat whose state it could not read (ms). */
  recheckWait?: number
}

type StartInput = {
  workspaceId: string
  subject: Subject
  reviewers: AgentChoice[]
  requester?: Review['requester']
}

const ENDED = new Set(['turn_completed', 'turn_failed', 'session_closed'])
/** The statuses of a chat that is still at work. */
const WORKING = new Set(['starting', 'active', 'awaiting_approval'])

/** What starting one reviewer's chat came to. */
type Started = Awaited<ReturnType<ModuleConversationService['create']>> | { ok: false; message: string }

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createReviews(deps: ReviewsDeps) {
  const withLock = createKeyedLock()
  const stores = new Map<string, ReviewStore>()
  const storeFor = (root: string): ReviewStore => {
    let store = stores.get(root)
    if (!store) {
      store = createReviewStore(deps.storage, root, deps.log)
      stores.set(root, store)
    }
    return store
  }
  /** Reviews whose reviewers are being started, so that their first tool calls wait for the chats to be recorded. */
  const starting = new Map<string, Promise<void>>()
  const startKey = (root: string, id: string) => `${root}\n${id}`
  /** The chats that the worker listens to, so that it hears a reviewer stop without finishing. */
  const listening = new Map<string, () => void>()
  /** Reviews with a reviewer whose chat's state could not be read, to look at again. */
  const doubtful = new Set<string>()
  let recheckTimer: ReturnType<typeof setTimeout> | undefined
  /** Reviewers' chats that exist but are not recorded yet, so that none of them can ask for a review meanwhile. */
  const reviewerChats = new Set<string>()
  /** Work that runs after a call has answered, so that tests can wait for it. */
  const pending = new Set<Promise<unknown>>()
  // BuildDog ends a call when it answers, and refuses anything that work set
  // going by that call asks of it afterwards. So work that outlives its call
  // (hearing a reviewer's chat end, and looking at a review again) starts as
  // the extension's own work. The reviews are made in `activate`, and a
  // background extension's own work may call BuildDog at any time.
  const ownWork = new AsyncResource('reviews')
  const track = <T>(start: () => Promise<T>): Promise<T> => {
    const work = ownWork.runInAsyncScope(start)
    pending.add(work)
    void work.finally(() => pending.delete(work)).catch(() => {})
    return work
  }

  const needChats = (): ModuleConversationService => {
    if (!deps.chats) throw new OpError('unavailable', 'This BuildDog does not let extensions start chats, so it cannot start a reviewer.')
    return deps.chats
  }

  const read = async (root: string, id: string): Promise<{ store: ReviewStore; index: ReviewIndex; review: Review }> => {
    const store = storeFor(root)
    const index = await store.readIndex()
    const review = index.rows.some((row) => row.id === id) ? await store.readReview(id) : null
    if (!review) throw new OpError('not_found', `There is no review ${id} in this project. Call review_list to see the reviews.`)
    return { store, index, review }
  }

  /** A review is running while a reviewer runs, unless the owner stopped it. */
  const settle = (review: Review): void => {
    if (review.state === 'stopped') return
    review.state = review.reviewers.some((reviewer) => isRunning(reviewer.state)) ? 'running' : 'finished'
  }

  const save = async (store: ReviewStore, index: ReviewIndex, review: Review): Promise<void> => {
    review.updatedAt = deps.now()
    settle(review)
    await store.save(index, review)
    deps.changed(store.root)
  }

  /** Changes one review under the project's lock, and saves it. */
  const change = async <T>(root: string, id: string, work: (review: Review) => T | Promise<T>): Promise<T> => {
    const result = await withLock(root, async () => {
      const { store, index, review } = await read(root, id)
      const result = await work(review)
      await save(store, index, review)
      return result
    })
    // A review with a reviewer whose chat could not be read is looked at again on its next change.
    if (doubtful.delete(startKey(root, id))) track(() => recheck(root, id))
    return result
  }

  // ── Listening to reviewers' chats ──────────────────────────────────────────

  const listen = (root: string, id: string, ref: ChatRef): void => {
    if (!deps.chats || listening.has(ref.agentId)) return
    const off = deps.chats.subscribe(ref, (event) => {
      if (ENDED.has(event.type)) track(() => ended(root, id, ref.agentId))
    })
    listening.set(ref.agentId, off)
  }

  const stopListening = (agentId: string): void => {
    listening.get(agentId)?.()
    listening.delete(agentId)
  }

  /** A reviewer's chat ended its turn or its session: a reviewer that did not finish is left unfinished. */
  const ended = async (root: string, id: string, agentId: string): Promise<void> => {
    await starting.get(startKey(root, id))
    try {
      await change(root, id, (review) => {
        const reviewer = review.reviewers.find((each) => each.agentId === agentId)
        if (!reviewer || !isRunning(reviewer.state)) return
        reviewer.state = 'unfinished'
        reviewer.endedAt = deps.now()
      })
    } catch (error) {
      deps.log(`Reviews could not record that a reviewer of ${id} stopped: ${messageOf(error)}`)
    }
  }

  // ── Starting ───────────────────────────────────────────────────────────────

  /** Makes room for one more review by dropping the oldest ones that are not running. */
  const prune = async (store: ReviewStore, index: ReviewIndex): Promise<void> => {
    while (index.rows.length >= LIMITS.reviews) {
      const oldest = [...index.rows].sort((a, b) => a.createdAt - b.createdAt).find((row) => row.state !== 'running')
      if (!oldest) throw new OpError('conflict', 'This project has no review that is not running to make room with.')
      await store.remove(index, oldest.id)
    }
  }

  /**
   * Starts a review's chats, and records each reviewer the moment its chat
   * exists, so that the chat is known as a reviewer before it can call a tool.
   */
  const startChats = (root: string, review: Review, choices: AgentChoice[], bound: number): Promise<void> => {
    const chats = deps.chats
    const prompt = reviewerPrompt(review)
    // Each chat is created here, in the call that started the review, so that
    // BuildDog checks it against whoever set that call off: the agent that
    // asked, or the viewer that pressed. Only what follows is the worker's own.
    const creating = choices.map((choice): Promise<Started> => {
      if (!chats) return Promise.resolve({ ok: false, message: 'This BuildDog does not let extensions start chats.' })
      try {
        return chats
          .create({
            workspaceId: review.workspaceId,
            prompt,
            name: reviewerName(review),
            ...(choice.cli ? { cli: choice.cli } : {}),
            ...(choice.cli && choice.model ? { model: choice.model } : {}),
          })
          .catch((error: unknown) => ({ ok: false as const, message: messageOf(error) }))
      } catch (error) {
        return Promise.resolve({ ok: false, message: messageOf(error) })
      }
    })
    /** The reviewers whose chat answered, and the ones whose chat came too late to count. */
    const answered = new Set<number>()
    const late = new Set<number>()
    const made: ChatRef[] = []
    const record = async (i: number, result: Started): Promise<void> => {
      answered.add(i)
      const choice = choices[i] as AgentChoice
      if (late.has(i)) {
        // The reviewer was recorded as not started. A chat that starts after all is stopped, so that none reviews unrecorded.
        if (result.ok && chats) await chats.stop(result.conversation).catch(() => undefined)
        return
      }
      if (result.ok) {
        made[i] = result.conversation
        reviewerChats.add(result.conversation.agentId)
        // Listen at once: a reviewer can end its turn while the others start.
        listen(root, review.id, result.conversation)
      }
      // The owner may have stopped the review while its chats were starting.
      const halted = await change(root, review.id, (stored) => {
        const halted = stored.state === 'stopped'
        stored.reviewers[i] = recorded(review, choice, result, halted)
        return halted
      })
      if (result.ok) reviewerChats.delete(result.conversation.agentId)
      if (halted && result.ok && chats) {
        stopListening(result.conversation.agentId)
        await chats.stop(result.conversation).catch(() => undefined)
      }
    }
    const done = ownWork.runInAsyncScope(async () => {
      const outcomes = await Promise.allSettled(creating.map((each, i) => each.then((result) => record(i, result))))
      const failed = outcomes.find((outcome) => outcome.status === 'rejected')
      if (failed) {
        await abandon(root, review, choices, made, messageOf(failed.reason))
        return
      }
      await recheck(root, review.id)
    })
    track(() => done)
    if (!Number.isFinite(bound)) return done
    // A start that someone waits on waits only so long. A reviewer whose chat
    // has not answered by then is recorded as not started, and says why.
    let timer: ReturnType<typeof setTimeout> | undefined
    const cutOff = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, bound)
    }).then(() =>
      ownWork.runInAsyncScope(async () => {
        const waiting = choices.map((_, i) => i).filter((i) => !answered.has(i))
        if (waiting.length === 0) return
        for (const i of waiting) late.add(i)
        await change(root, review.id, (stored) => {
          for (const i of waiting) {
            const choice = choices[i] as AgentChoice
            stored.reviewers[i] = recorded(review, choice, { ok: false, message: `Its chat did not start within ${Math.round(bound / 1000)} seconds.` }, false)
          }
        })
      }),
    )
    return Promise.race([done, cutOff]).finally(() => clearTimeout(timer))
  }

  /**
   * Stops every chat that a review's start made, after the start failed part
   * of the way, and records its reviewers as failed, so that no chat is left
   * reviewing with nothing to report to.
   */
  const abandon = async (root: string, review: Review, choices: AgentChoice[], made: ChatRef[], message: string): Promise<void> => {
    deps.log(`Reviews could not finish starting the reviewers of ${review.id}: ${message}`)
    for (const ref of made) {
      if (!ref) continue
      stopListening(ref.agentId)
      await deps.chats?.stop(ref).catch(() => undefined)
    }
    try {
      await change(root, review.id, (stored) => {
        choices.forEach((choice, i) => {
          const ref = made[i]
          const now = stored.reviewers[i]
          if (!ref && now && !isRunning(now.state)) return
          stored.reviewers[i] = {
            ...recorded(review, choice, { ok: false, message: `Reviews could not finish starting this reviewer: ${message}` }, false),
            ...(ref ? { workspaceId: ref.workspaceId, agentId: ref.agentId } : {}),
          }
        })
      })
    } finally {
      for (const ref of made) if (ref) reviewerChats.delete(ref.agentId)
    }
  }

  /** The reviewer that one chat's start leaves: running, or failed with the reason. */
  const recorded = (
    review: Review,
    choice: AgentChoice,
    result: Started,
    halted: boolean,
  ): Reviewer => {
    if (!result.ok) {
      return {
        workspaceId: review.workspaceId,
        agentId: '',
        cli: choice.cli,
        ...(choice.model ? { model: choice.model } : {}),
        state: 'failed',
        error: result.message,
        startedAt: deps.now(),
        endedAt: deps.now(),
      }
    }
    const conversation = result.conversation
    return {
      workspaceId: conversation.workspaceId,
      agentId: conversation.agentId,
      cli: conversation.cli || choice.cli,
      ...(conversation.modelId || choice.model ? { model: conversation.modelId || choice.model } : {}),
      state: halted ? 'unfinished' : 'running',
      startedAt: deps.now(),
      ...(halted ? { endedAt: deps.now() } : {}),
    }
  }

  /**
   * Whether a chat that is not working has ended a turn: `ended` when its
   * transcript shows a turn that completed or failed, or a closed session, or
   * when it has a reply; `waiting` when it has no finished turn yet, which
   * the worker will hear because it listens; `unknown` when neither could be
   * read.
   */
  const turnOf = async (chats: ModuleConversationService, ref: ChatRef): Promise<'ended' | 'waiting' | 'unknown'> => {
    const transcript = await chats.transcript(ref).catch(() => null)
    if (transcript?.ok) return transcript.events.some((event) => ENDED.has(event.type)) ? 'ended' : 'waiting'
    const reply = await chats.reply(ref).catch(() => null)
    if (reply?.ok) return 'ended'
    return reply?.code === 'no_reply' ? 'waiting' : 'unknown'
  }

  /**
   * Leaves unfinished each running reviewer whose chat is no longer working,
   * for a chat that ended before the worker was listening to it. A review
   * with a chat whose state could not be read is looked at again later.
   */
  const reconcile = async (root: string, id: string): Promise<void> => {
    const chats = deps.chats
    if (!chats) return
    const status = new Map((await chats.list()).map((chat) => [chat.agentId, chat.status]))
    const { review } = await read(root, id)
    const over = new Set<string>()
    let unsure = false
    for (const reviewer of review.reviewers) {
      if (!reviewer.agentId || !isRunning(reviewer.state)) continue
      const now = status.get(reviewer.agentId) ?? 'absent'
      if (WORKING.has(now)) continue
      const turn = now === 'ready' ? await turnOf(chats, reviewer) : 'ended'
      if (turn === 'ended') over.add(reviewer.agentId)
      if (turn === 'unknown') unsure = true
    }
    if (over.size > 0) {
      await change(root, id, (stored) => {
        for (const reviewer of stored.reviewers) {
          if (!over.has(reviewer.agentId) || !isRunning(reviewer.state)) continue
          reviewer.state = 'unfinished'
          reviewer.endedAt = deps.now()
          stopListening(reviewer.agentId)
        }
      })
    }
    if (unsure) doubt(root, id)
  }

  /** Reconciles a review, and when that fails, logs it and tries again later rather than giving up on the review. */
  const recheck = async (root: string, id: string): Promise<void> => {
    try {
      await reconcile(root, id)
    } catch (error) {
      deps.log(`Reviews could not check the reviewers of ${id}, and will look again: ${messageOf(error)}`)
      doubt(root, id)
    }
  }

  /** Marks a review to be reconciled again on its next change, and in a few minutes at the latest. */
  const doubt = (root: string, id: string): void => {
    doubtful.add(startKey(root, id))
    if (recheckTimer) return
    // The timer runs as the extension's own work, like everything else that outlives a call.
    recheckTimer = setTimeout(ownWork.bind(() => {
      recheckTimer = undefined
      const keys = [...doubtful]
      doubtful.clear()
      for (const key of keys) {
        const cut = key.lastIndexOf('\n')
        track(() => recheck(key.slice(0, cut), key.slice(cut + 1)))
      }
    }), deps.recheckWait ?? 3 * 60 * 1000)
    recheckTimer.unref?.()
  }

  /**
   * Records a review and starts its reviewers, and answers once every chat
   * has started or failed to. A chat that asks while a review that it asked
   * for is running is answered that review, whatever it asks about, and a
   * project runs at most LIMITS.running reviews at once. Both are decided
   * under the project's lock, so two calls at once cannot both pass.
   */
  const startReview = async (root: string, input: StartInput, bound: number): Promise<{ review: Review; already: boolean; chats: Promise<void> }> => {
    if (input.reviewers.length === 0 || input.reviewers.length > LIMITS.reviewers) {
      throw new OpError('not_allowed', `A review has from 1 to ${LIMITS.reviewers} reviewers.`)
    }
    needChats()
    await deps.projects.remember(root)
    let release = (): void => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const reserved = await withLock(root, async (): Promise<{ review: Review; already: boolean }> => {
      const store = storeFor(root)
      const index = await store.readIndex()
      const running = index.rows.filter((row) => row.state === 'running')
      const asker = input.requester?.agentId
      if (asker && (reviewerChats.has(asker) || index.rows.some((row) => row.reviewers.some((each) => each.agentId === asker)))) {
        throw new OpError('not_allowed', 'A reviewer may not ask for a review. Report what you found with review_report instead.')
      }
      const mine = asker ? running.find((row) => row.requester === asker) : undefined
      if (mine) {
        const existing = await store.readReview(mine.id)
        if (existing) return { review: existing, already: true }
      }
      // The cap holds back agents only. The owner's own starts are never refused by it.
      if (asker && running.filter((row) => row.requester).length >= LIMITS.running) {
        throw new OpError(
          'conflict',
          `This project already has ${LIMITS.running} reviews running that agents asked for, which is their most. Wait for one to finish, or ask the owner to stop one.`,
        )
      }
      await prune(store, index)
      const at = deps.now()
      const created: Review = {
        id: `r${index.next}`,
        subject: input.subject,
        workspaceId: input.workspaceId,
        ...(input.requester ? { requester: input.requester } : {}),
        // Each reviewer shows as starting until its chat exists.
        reviewers: input.reviewers.map((choice) => ({
          workspaceId: input.workspaceId,
          agentId: '',
          cli: choice.cli,
          ...(choice.model ? { model: choice.model } : {}),
          state: 'starting' as const,
          startedAt: at,
        })),
        findings: [],
        state: 'running',
        createdAt: at,
        updatedAt: at,
        nextFinding: 1,
      }
      index.next += 1
      starting.set(startKey(root, created.id), gate)
      await save(store, index, created)
      return { review: created, already: false }
    })
    if (reserved.already) {
      release()
      return { ...reserved, chats: Promise.resolve() }
    }
    const review = reserved.review
    const chats = startChats(root, review, input.reviewers, bound)
    void chats
      .finally(() => {
        starting.delete(startKey(root, review.id))
        release()
      })
      .catch(() => undefined)
    return { review, already: false, chats }
  }

  /** Records a review and starts its reviewers, and answers once every chat has started or failed to. */
  const start = async (root: string, input: StartInput): Promise<Review> => {
    const { review, chats } = await startReview(root, input, Number.POSITIVE_INFINITY)
    await chats
    return (await read(root, review.id)).review
  }

  /**
   * Records a review and creates its reviewers' chats in the caller's call,
   * as `start` does, but waits for them only up to `startBound`, so that a
   * press is answered inside its deadline. A reviewer whose chat has not
   * answered by then is recorded as not started.
   */
  const begin = async (root: string, input: StartInput): Promise<Review> => {
    const { review, chats } = await startReview(root, input, deps.startBound ?? 20_000)
    await chats.catch((error: unknown) => deps.log(`Reviews could not start the reviewers of ${review.id}: ${messageOf(error)}`))
    return review
  }

  // ── What the tools do ──────────────────────────────────────────────────────

  /** The reviewer of this review that the caller is, or a refusal that says why not. */
  const reviewerOf = (review: Review, caller: Caller): Reviewer => {
    const reviewer = caller.verified && caller.agentId ? review.reviewers.find((each) => each.agentId === caller.agentId) : undefined
    if (!reviewer) throw new OpError('not_allowed', `Only a reviewer of review ${review.id} may report on it, and this chat is not one.`)
    if (review.state === 'stopped') throw new OpError('conflict', `The owner stopped review ${review.id}. Stop reviewing.`)
    if (reviewer.state === 'finished') throw new OpError('conflict', `This chat already finished review ${review.id}.`)
    return reviewer
  }

  const report = async (root: string, caller: Caller, id: string, inputs: FindingInput[]): Promise<Finding[]> => {
    await starting.get(startKey(root, id))
    return change(root, id, (review) => {
      const reviewer = reviewerOf(review, caller)
      // Each reviewer with a chat has an equal share, so the first to report cannot crowd out the rest.
      const sharing = Math.max(1, review.reviewers.filter((each) => each.agentId && each.state !== 'failed').length)
      const share = Math.floor(LIMITS.findings / sharing)
      const byteShare = Math.floor(LIMITS.findingBytes / sharing)
      const own = review.findings.filter((each) => each.by === reviewer.agentId)
      const room = share - own.length
      if (inputs.length > room) {
        throw new OpError(
          'conflict',
          room <= 0
            ? `This chat already reported ${share} findings on review ${review.id}, its share. Finish with review_finish.`
            : `This chat has room for ${room} more ${room === 1 ? 'finding' : 'findings'} on review ${review.id}, its share. Report at most ${room}, the most important first.`,
        )
      }
      const used = own.reduce((sum, each) => sum + findingBytes(each), 0)
      const adding = inputs.reduce((sum, each) => sum + findingBytes(each), 0)
      if (used + adding > byteShare) {
        throw new OpError(
          'conflict',
          `This chat has room for about ${Math.max(0, byteShare - used)} more characters of findings on review ${review.id}, its share. Report fewer findings, or shorten them.`,
        )
      }
      const at = deps.now()
      const added = inputs.map(
        (input): Finding => ({
          id: `f${review.nextFinding++}`,
          by: reviewer.agentId,
          ...input,
          at,
          state: 'open',
        }),
      )
      review.findings.push(...added)
      // A reviewer that was left unfinished and is reporting again is running again.
      if (reviewer.state === 'unfinished') {
        reviewer.state = 'running'
        delete reviewer.endedAt
        listen(root, review.id, reviewer)
      }
      return added
    })
  }

  const finish = async (root: string, caller: Caller, id: string, verdict: Verdict, summary: string): Promise<Review> => {
    await starting.get(startKey(root, id))
    return change(root, id, (review) => {
      const reviewer = reviewerOf(review, caller)
      reviewer.state = 'finished'
      reviewer.verdict = verdict
      reviewer.summary = summary
      reviewer.endedAt = deps.now()
      stopListening(reviewer.agentId)
      return review
    })
  }

  /**
   * Asks for a review on behalf of an agent's chat. The reviewers are always
   * new chats that the extension starts, so the chat that asks can never be
   * its own reviewer; and a reviewer may not ask for reviews, so that reviews
   * cannot start one another without end.
   */
  const request = async (
    caller: Caller,
    input: { pullRequest?: Extract<Subject, { kind: 'pull_request' }>; base?: string; reviewer?: AgentChoice },
  ): Promise<{ review: Review; already: boolean }> => {
    if (!caller.verified || !caller.agentId || !caller.workspaceId) {
      throw new OpError('not_allowed', 'Only a chat that BuildDog started may ask for a review, because the review is recorded against that chat.')
    }
    const { root, folder } = await deps.projects.of(caller.workspaceId)
    await startsSettled(root)
    let subject: Subject
    if (input.pullRequest) {
      subject = input.pullRequest
    } else {
      const git = await deps.gitInfo(caller.workspaceId)
      if (!git.ok) throw new OpError('not_allowed', `This chat's folder is not a git repository that Reviews can read: ${git.message}`)
      if (!git.branch) throw new OpError('not_allowed', 'This chat is not on a branch, so there is no branch to review. Name a pull request instead.')
      subject = { kind: 'branch', folder, branch: branchToReview(git.branch), base: input.base ?? (await deps.defaultBase(folder)) }
    }
    const chats = needChats()
    const ownChat = (await chats.list()).some((chat) => chat.agentId === caller.agentId)
    const reviewers = input.reviewer ? [input.reviewer] : await defaultReviewers()
    // An agent's call waits for its reviewers' chats, so that it can tell the agent who reviews.
    const started = await startReview(
      root,
      { workspaceId: caller.workspaceId, subject, reviewers, requester: { workspaceId: caller.workspaceId, agentId: caller.agentId, ownChat } },
      Number.POSITIVE_INFINITY,
    )
    await started.chats
    return { review: (await read(root, started.review.id)).review, already: started.already }
  }

  /**
   * Waits for every review of the project that is starting. A reviewer's
   * opening prompt runs before its chat's id is known, so a reviewer could
   * ask before it is recorded as one. Once its review has started, it is.
   */
  const startsSettled = async (root: string): Promise<void> => {
    const gates = [...starting].filter(([key]) => key.startsWith(`${root}\n`)).map(([, gate]) => gate)
    if (gates.length === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), deps.startWait ?? 30_000)
    })
    const settled = await Promise.race([Promise.all(gates).then(() => true), late])
    clearTimeout(timer)
    if (!settled) throw new OpError('unavailable', 'Reviews is still starting another review in this project. Ask again in a minute.')
  }

  /** The reviewers that the owner chose in the panel, or the panel's default one. */
  const defaultReviewers = async (): Promise<AgentChoice[]> => {
    const stored = await deps.storage.get({ key: REVIEWERS_KEY })
    const value = stored.ok && stored.found ? stored.value : undefined
    const choices = Array.isArray(value)
      ? value
          .filter((each): each is AgentChoice => typeof each === 'object' && each !== null && typeof (each as AgentChoice).cli === 'string')
          .slice(0, LIMITS.reviewers)
          .map((each) => ({ cli: each.cli, ...(typeof each.model === 'string' && each.model ? { model: each.model } : {}) }))
      : []
    return choices.length > 0 ? choices : [{ ...DEFAULT_REVIEWER }]
  }

  // ── What the owner does ────────────────────────────────────────────────────

  const stop = (root: string, id: string): Promise<Review> =>
    change(root, id, async (review) => {
      if (review.state !== 'running') return review
      for (const reviewer of review.reviewers) {
        if (!isRunning(reviewer.state)) continue
        stopListening(reviewer.agentId)
        if (reviewer.agentId && deps.chats) {
          const stopped = await deps.chats.stop(reviewer).catch((error: unknown) => ({ ok: false as const, message: messageOf(error) }))
          if (!stopped.ok) deps.log(`Reviews could not stop a reviewer's chat of ${id}: ${stopped.message}`)
        }
        reviewer.state = 'unfinished'
        reviewer.endedAt = deps.now()
      }
      review.state = 'stopped'
      return review
    })

  const findingsOf = (review: Review, ids: readonly string[]): Finding[] =>
    ids.map((findingId) => {
      const finding = review.findings.find((each) => each.id === findingId)
      if (!finding) throw new OpError('not_found', `Review ${review.id} has no finding ${findingId}.`)
      return finding
    })

  const dismiss = (root: string, id: string, ids: readonly string[], dismissed: boolean): Promise<Review> =>
    change(root, id, (review) => {
      for (const finding of findingsOf(review, ids)) finding.state = dismissed ? 'dismissed' : 'open'
      return review
    })

  /**
   * Sends chosen findings to the chat that asked for the review when the
   * extension started that chat, or else to a new chat on the agent chosen,
   * in the review's workspace. A chat that the extension did not start cannot
   * be sent a message (BuildDog refuses it), so the findings go to a new chat.
   *
   * The send or the create is called here, in the caller's call, so that
   * BuildDog checks it against whoever set that call off. A new chat is
   * waited for only up to `startBound`. When it comes later, the findings
   * are marked as sent once it has started, as the extension's own work, and
   * `finishing` settles then, or rejects when the chat did not start.
   */
  const send = async (
    root: string,
    id: string,
    ids: readonly string[],
    agent: AgentChoice | undefined,
  ): Promise<{ to: 'requester' | 'new'; chat: ChatRef | null; finishing: Promise<void> }> => {
    const chats = needChats()
    const { review } = await read(root, id)
    const findings = findingsOf(review, ids)
    const message = sendPrompt(review, findings)
    if (review.requester?.ownChat) {
      const chat = { workspaceId: review.requester.workspaceId, agentId: review.requester.agentId }
      // BuildDog answers a send when the chat's turn ends. Wait only long
      // enough to hear a refusal; a send still going then has been taken.
      const sending = chats.send(chat, { message }).catch((error: unknown) => ({ ok: false as const, code: 'failed', message: messageOf(error) }))
      track(() => sending)
      let timer: ReturnType<typeof setTimeout> | undefined
      const early = await Promise.race([
        sending,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), deps.sendWait ?? 3000)
        }),
      ])
      clearTimeout(timer)
      if (early && !early.ok) throw new OpError('unavailable', `The chat that asked for the review could not be sent the findings: ${early.message}`)
      await markSent(root, id, ids)
      return { to: 'requester', chat, finishing: Promise.resolve() }
    }
    if (!agent) throw new OpError('not_allowed', 'Choose the agent for the new chat.')
    let creating: Promise<Started>
    try {
      creating = chats
        .create({
          workspaceId: review.workspaceId,
          prompt: message,
          name: `Fix review ${review.id}`,
          cli: agent.cli,
          ...(agent.model ? { model: agent.model } : {}),
        })
        .catch((error: unknown) => ({ ok: false as const, message: messageOf(error) }))
    } catch (error) {
      creating = Promise.resolve({ ok: false, message: messageOf(error) })
    }
    const finishing = track(async (): Promise<ChatRef> => {
      const created = await creating
      if (!created.ok) throw new OpError('unavailable', `The chat could not be started: ${created.message}`)
      await markSent(root, id, ids)
      return { workspaceId: created.conversation.workspaceId, agentId: created.conversation.agentId }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    const inTime = await Promise.race([
      finishing,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deps.startBound ?? 20_000)
      }),
    ]).finally(() => clearTimeout(timer))
    return { to: 'new', chat: inTime, finishing: finishing.then(() => undefined) }
  }

  const markSent = (root: string, id: string, ids: readonly string[]): Promise<void> =>
    change(root, id, (stored) => {
      const at = deps.now()
      for (const finding of stored.findings) if (ids.includes(finding.id)) finding.sentAt = at
    })

  // ── Reading ────────────────────────────────────────────────────────────────

  const list = async (root: string): Promise<ReviewRow[]> => {
    const index = await storeFor(root).readIndex()
    return [...index.rows].sort((a, b) => b.createdAt - a.createdAt || Number(b.id.slice(1)) - Number(a.id.slice(1)))
  }

  const get = async (root: string, id: string): Promise<Review> => (await read(root, id)).review

  /** Waits until the review's reviewers have started, so that a reviewer's first call finds its chat recorded. */
  const started = async (root: string, id: string): Promise<void> => {
    await starting.get(startKey(root, id))
  }

  /**
   * After the worker starts: listens again to every reviewer that was
   * running, and leaves unfinished each one whose chat is no longer working,
   * because it ended while nobody listened.
   */
  const resume = async (): Promise<void> => {
    if (!deps.chats) return
    const chats = await deps.chats.list()
    const working = new Map(chats.map((chat) => [chat.agentId, chat.status]))
    for (const root of await deps.projects.all()) {
      const rows = (await storeFor(root).readIndex()).rows.filter((row) => row.state === 'running')
      for (const row of rows) {
        await change(root, row.id, (review) => {
          for (const reviewer of review.reviewers) {
            if (!isRunning(reviewer.state)) continue
            const status = working.get(reviewer.agentId)
            if (reviewer.agentId && status && WORKING.has(status)) {
              listen(root, review.id, reviewer)
              continue
            }
            reviewer.state = reviewer.agentId ? 'unfinished' : 'failed'
            if (!reviewer.agentId) reviewer.error = 'BuildDog closed before the chat started.'
            reviewer.endedAt = deps.now()
          }
        })
      }
    }
  }

  return {
    start,
    begin,
    request,
    report,
    finish,
    stop,
    dismiss,
    send,
    list,
    get,
    started,
    resume,
    read,
    change,
    withLock,
    storeFor,
    /** Waits for the work that calls left running. */
    async idle(): Promise<void> {
      while (pending.size > 0) await Promise.allSettled([...pending])
    },
    close(): void {
      clearTimeout(recheckTimer)
      recheckTimer = undefined
      for (const off of listening.values()) off()
      listening.clear()
    },
  }
}

export type Reviews = ReturnType<typeof createReviews>
