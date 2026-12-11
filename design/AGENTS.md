# Design — a BuildDog extension

This project is a BuildDog extension, written with `@builddog/extension-sdk`.
It never compiles against the app's source: the SDK is the whole contract.

**Read first:** the extension guide. Call BuildDog's `extension.guide` tool
with topic `start` before changing anything. Without BuildDog's tools the same
topics are the files in `node_modules/@builddog/extension-sdk/guide/` (after
`npm install`). The SDK's type declarations in
`node_modules/@builddog/extension-sdk/dist/*.d.ts` are the authority on every
signature. What the extension does is in `README.md`.

## How the source loads

BuildDog loads the files in `extension/` as they are; nothing is compiled.

- The worker (`src/main.ts` and `src/worker/`) runs in Node. BuildDog strips
  its types, so write only erasable TypeScript (no `enum`, no `namespace`) and
  import relative files without an extension.
- The door (`src/door/`) runs in a sandboxed frame in the desktop's own
  window. Its JSX is the classic form: `h` and `Fragment` come from
  `src/door/h.ts`, which takes them from the Preact build in `src/door/vendor/`.
  A frame imports only its own files by relative paths, has no network and no
  Node, and asks the worker for everything through `studio.methods()`.
- `src/contract.ts` is shared by both, so it uses nothing that only Node has.
- Previews draw into shadow roots. The worker rewrites a bundle's `:root` and
  `body` selectors to `:host` and removes scripts, event handler attributes
  and outbound links before anything reaches the door.

## Tests

Write tests as `test/*.test.ts` with `node:test` and `node:assert`. `npm test`
runs them, loading TypeScript the way BuildDog loads the extension. Drive the
worker with `createFakeMainHost` from `@builddog/extension-sdk/testing`,
handing it `manifest` from `./manifest`, and check what agents are told with
`agentContextFor`.

## Rules

- Everything the extension adds is declared in `extension/extension.json`.
  Keep the permissions to what it uses: it reads the server's projects and
  writes `design-system/` into them.
- The worker trusts no path that the door sends. It reads only a listed
  project's system or the example, and writes only into a listed project.
- Store data with `getModuleStorage(studio)`, never in files in the home folder.
- A bundle's markup is untrusted input: never run it, and never let it choose
  a path.
- Run `npm run check` before calling anything done.
