// A project's reviews in the extension's module storage.
//
// Each review is one key (`review.r12`), findings and all, and the `reviews`
// key holds a short row for each one, so that the list of reviews reads one
// key and never a finding. A review stays far under BuildDog's 1 MB cap on one
// value because of the caps in LIMITS, and the index stays small because a
// project keeps at most LIMITS.reviews reviews.
//
// Workspace keys live in the project's store, which BuildDog keeps per project
// whichever checkout asks, so a chat in a worktree reaches the same reviews as
// the main checkout.

import type { ModuleStorageService } from '@builddog/extension-sdk'

import { emptyIndex, INDEX_KEY, type Review, type ReviewIndex, reviewKey, rowOf } from './model'
import { OpError } from './validate'

export type ReviewStore = {
  readonly root: string
  readIndex(): Promise<ReviewIndex>
  readReview(id: string): Promise<Review | null>
  /** Writes the review, then its row in `index`, which it changes in place. */
  save(index: ReviewIndex, review: Review): Promise<void>
  /** Deletes a review and its row in `index`, which it changes in place, and any review key that no row names. Call it under the project's lock. */
  remove(index: ReviewIndex, id: string): Promise<void>
}

function fail(result: { ok: false; message: string }, what: string): never {
  throw new OpError('unavailable', `Reviews could not ${what}: ${result.message}`)
}

export function createReviewStore(storage: ModuleStorageService, root: string, log: (message: string) => void): ReviewStore {
  const scope = { workspaceRoot: root }

  const set = async (key: string, value: unknown): Promise<void> => {
    const result = await storage.set({ key, value, ...scope })
    if (!result.ok) fail(result, `save ${key}`)
  }

  // Rebuilds the index from the review keys, for a project whose index was lost.
  const rebuild = async (): Promise<ReviewIndex> => {
    const index = emptyIndex()
    const listed = await storage.list({ ...scope, prefix: 'review.' })
    if (!listed.ok) fail(listed, 'list the reviews')
    const keys = listed.keys.filter((key) => key.startsWith('review.'))
    if (keys.length === 0) return index
    const values = await storage.getMany({ keys, ...scope })
    if (!values.ok) fail(values, 'read the reviews')
    for (const key of keys) {
      const review = values.values[key] as Review | undefined
      if (!review) continue
      index.rows.push(rowOf(review))
      index.next = Math.max(index.next, Number(review.id.slice(1)) + 1)
    }
    index.rows.sort((a, b) => a.createdAt - b.createdAt)
    return index
  }

  return {
    root,
    async readIndex() {
      const result = await storage.get({ key: INDEX_KEY, ...scope })
      if (!result.ok) fail(result, 'read the list of reviews')
      const value = result.found ? (result.value as ReviewIndex | undefined) : undefined
      if (value?.version !== 1 || !Array.isArray(value.rows)) return rebuild()
      return value
    },
    async readReview(id) {
      const result = await storage.get({ key: reviewKey(id), ...scope })
      if (!result.ok) fail(result, `read review ${id}`)
      return result.found ? (result.value as Review) : null
    },
    async save(index, review) {
      await set(reviewKey(review.id), review)
      const row = rowOf(review)
      const at = index.rows.findIndex((existing) => existing.id === review.id)
      if (at === -1) index.rows.push(row)
      else index.rows[at] = row
      await set(INDEX_KEY, index)
    },
    async remove(index, id) {
      // The row goes first, so that a failure between the two leaves a key
      // that no row names, rather than a row with no review. Each removal
      // then deletes every key that no row names, so such a key lasts only
      // until the next one. Removals are rare, since they happen only when a
      // project is full, and run under the project's lock, so the sweep cannot
      // catch a review that is being saved between its key and its row.
      index.rows = index.rows.filter((row) => row.id !== id)
      await set(INDEX_KEY, index)
      const listed = await storage.list({ ...scope, prefix: 'review.' })
      if (!listed.ok) fail(listed, 'list the reviews')
      const named = new Set(index.rows.map((row) => reviewKey(row.id)))
      for (const key of listed.keys) {
        if (!key.startsWith('review.') || named.has(key)) continue
        // A key that will not go is tried again by the next removal, and never stops this one.
        const result = await storage.delete({ key, ...scope })
        if (!result.ok) log(`Reviews could not delete ${key}, which no review names, and will try again: ${result.message}`)
      }
    },
  }
}
