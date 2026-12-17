# Canvas — a BuildDog extension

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
- The door (`src/door/`) runs in a sandboxed frame. It draws with React from
  `src/vendor/excalidraw.js`, through `React.createElement` rather than JSX. A
  frame imports only its own files by relative paths, has no network and no
  Node, and asks the worker for everything through `studio.methods()`. Each
  message is at most 64 KiB and a frame sends at most 120 in ten seconds, so
  large values go through `transfer.put` and `transfer.get` in pieces, and
  `src/door/client.ts` paces the door's calls.
- The hidden page (`src/geometry/`) is loaded as a frame is, and serves the
  worker with `studio.serve`. A call to it may carry 16 MiB.
- `src/shared/` is used by all three, so it uses nothing that only Node or
  only a browser has.
- `src/vendor/` is built by `npm run vendor`. Do not edit it by hand.

## Tests

Write tests as `test/*.test.ts` with `node:test` and `node:assert`. `npm test`
runs them, loading TypeScript the way BuildDog loads the extension. Drive the
worker with `workerFixture` from `test/worker-fixtures.ts`, which puts it on
`createFakeMainHost` with the hidden page's methods mounted by
`mountHiddenPage` over a stub of the editor. The editor itself needs a
document, so the door and the page's mount are checked by `npm run check`
loading them, not by tests.

## Rules

- Everything the extension adds is declared in `extension/extension.json`.
  The tools' descriptions and schemas there are the ones in
  `src/worker/tools.ts`, and a test holds them to it.
- The person always wins: a change from the worker never lands mid-gesture
  and never goes on the undo stack. Keep `src/door/sync.ts` the one place
  that decides this, and test it there.
- A board is named by its id or its name, never by a path. Board files live
  only in the module's data folder.
- Run `npm run check` before calling anything done.
