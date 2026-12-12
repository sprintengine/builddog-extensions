// One lock per key, held across awaits.
//
// BuildDog runs one worker process per extension, but it hands that process
// every call as it arrives: two reviewers reporting at once run two handlers
// side by side, and each awaits storage. Without a lock both could read the
// review before either writes, and one report would be lost. Every change to
// a project's reviews runs inside `withLock(root, ...)`, so changes to one
// project happen one after another, while two projects never wait on each
// other.

type KeyedLock = <T>(key: string, work: () => Promise<T>) => Promise<T>

export function createKeyedLock(): KeyedLock {
  const tails = new Map<string, Promise<unknown>>()
  return async <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const before = tails.get(key) ?? Promise.resolve()
    let release = (): void => {}
    const mine = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = before.then(() => mine)
    tails.set(key, tail)
    await before
    try {
      return await work()
    } finally {
      release()
      if (tails.get(key) === tail) tails.delete(key)
    }
  }
}
