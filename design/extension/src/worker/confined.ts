// Reading files that must stay inside a folder.
//
// A bundle is a folder that anyone may have written, such as a repository
// opened as a project. A file or folder in it may be a link that leads out of
// it, to a key in the home folder say. So every read goes through the real
// path, checked to be inside the bundle's real folder, and the file is then
// opened without following a link put at that path in between, and refused
// when it is not a regular file or is larger than the limit.

import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'

/** `target` is `parent` or sits under it, as paths, without following links. */
export function isInsideOrEqual(parent: string, target: string): boolean {
  const rel = relative(resolve(parent), resolve(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** Where `path` really is, when that is inside the real folder of `base`; else null. */
export async function realPathInside(base: string, path: string): Promise<string | null> {
  const [realBase, real] = await Promise.all([realpath(base).catch(() => null), realpath(path).catch(() => null)])
  return realBase && real && isInsideOrEqual(realBase, real) ? real : null
}

/** A read refused because the file is larger than its limit. */
export class FileTooLarge extends Error {
  readonly code = 'EFILETOOLARGE'
}

const NO_FOLLOW = constants.O_NOFOLLOW ?? 0
const NON_BLOCK = constants.O_NONBLOCK ?? 0

/**
 * Read the file at the real path `path`: a regular file of at most `maxBytes`,
 * opened without following a link at the path.
 */
export async function readConfined(path: string, maxBytes: number): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | NO_FOLLOW | NON_BLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new Error(`Not a file: ${path}`)
    if (stat.size > maxBytes) throw new FileTooLarge(`${path} is larger than ${maxBytes} bytes.`)
    const bytes = await handle.readFile()
    if (bytes.byteLength > maxBytes) throw new FileTooLarge(`${path} is larger than ${maxBytes} bytes.`)
    return bytes
  } finally {
    await handle.close()
  }
}
