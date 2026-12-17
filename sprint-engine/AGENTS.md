# Sprint Engine — a BuildDog extension

This project is a BuildDog extension, written with
`@builddog/extension-sdk`. It never compiles against the app's source: the
SDK is the whole contract.

**Read first:** the extension guide. Call BuildDog's
`extension.guide` tool (on the `sprintengine-studio` MCP server) with topic
`start` before changing anything; its other topics answer "which surface",
"which API", "which permission" and "why won't it load". Without BuildDog's tools
the same topics are the files in `node_modules/@builddog/extension-sdk/guide/`
(after `npm install`). The SDK's own README is
`node_modules/@builddog/extension-sdk/README.md`, and its type declarations in
`node_modules/@builddog/extension-sdk/dist/*.d.ts` are the authority on every
signature. What the extension is for is in `IDEA.md`.

## Layout

| Path                          | What it is                                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extension/`                  | The extension, as BuildDog loads it: no build step. `npm run dev` loads this folder where it is, and `npm run pack` packs it                                                          |
| `extension/extension.json`    | What the extension is, what it adds to BuildDog, and the permissions it asks for. Every `entry` and `main` names a source file in `extension/src/`                                    |
| `extension/src/`              | Source, TypeScript as written. `src/main.ts` exports `activate(studio)`; `src/methods.ts` serves the door's methods; `src/door/` is the door, which runs in a frame         |
| `extension/assets/`           | The door's glyph on the app rail                                                                                                                                                    |
| `test/`                       | `manifest.ts` hands tests the validated manifest; `*.test.ts` are your tests                                                                                                        |
| `scripts/check-toolchain.mjs` | Is this machine ready: Node, npm, git, the SDK installed, extension.json valid                                                                                                      |

## Commands

```sh
npm install
node scripts/check-toolchain.mjs   # is this machine ready
npm run dev          # load extension/ into the running BuildDog, check it and reload it on every save
npm run check        # typecheck, tests, then builddog-extension check — run before calling anything done
npm test             # test/*.test.ts with node --test, TypeScript loaded as BuildDog loads it
npm run validate     # extension.json as BuildDog reads it
npm run pack         # the folder to publish
npm run keygen       # once: a signing key in ~/.builddog/keys/sprint-engine.key (never in this repo)
npx --no-install builddog-extension add main|mcp|settings|door   # add a part: files, test, contributions, permissions
```

`npm run dev` keeps running: it loads `extension/` into BuildDog as a
development folder and reloads it each time a file in it is saved. The first
time, approve it once in BuildDog (Settings → Extensions). After every reload it
checks the extension (`--check`: the manifest, the worker activated against
the SDK's fake host, each surface's imports) and writes a PNG of each surface
to `extension/.sprintengine/shots/` (`--shot`): open the picture to see what
you drew. `npx --no-install builddog-extension shot` takes one on demand.
`.sprintengine/` is git-ignored, and BuildDog skips dotted folders, so the shots
never ship.

## How the source loads

BuildDog loads the files in `extension/` as they are; nothing is compiled.

- The worker (`main`) runs in Node. BuildDog strips its types with Node's own
  transpiler, so write only erasable TypeScript (no `enum`, no `namespace`;
  `tsc` refuses them here), and import relative files without an extension.
- The board is a door (`contributes.doors`, with `"sidebar": true`): a frame
  that fills the window, whose entry is `extension/src/door/index.ts`. It runs
  in a sandboxed frame with no Node and no network, so the files under
  `src/door/` import only each other, `src/contract.ts`, and the files that
  touch nothing of Node (`src/model.ts`). It draws plain DOM with BuildDog's
  theme tokens, never markup from text, lists the projects in BuildDog's
  sidebar with `studio.nav`, and reads and changes the board through the
  worker's methods (`src/methods.ts`, typed by `src/contract.ts`). The worker
  sends `board.changed` with `studio.emit` when anything changed, and the
  door reads the board again. A frame's message is at most 64 KiB, so each
  answer is cut to fit one. Read the guide's `api-renderer` and `styling`
  topics.
- BuildDog ends a call when it answers, and refuses anything that work set
  going by that call asks of it afterwards. Work that outlives a tool call or
  a call of the door's methods runs as the worker's own work: it is started
  from `activate`, as the launcher's queue is. The test harness refuses late
  calls as BuildDog does, and `settled()` fails on one.
- `tsc` is the only type check: run `npm run typecheck` (or `npm run check`).

## Tests

Write tests in TypeScript as `test/*.test.ts` with `node:test` and
`node:assert`. `npm test` runs every test file with `node --test`, loading
TypeScript the way BuildDog loads the extension. Import the source extensionless
(`../extension/src/main`) and drive it with `createFakeMainHost` from
`@builddog/extension-sdk/testing`, handing it `manifest` from `./manifest`: it
keeps BuildDog's rules, so a missing permission fails here rather than in
BuildDog. `test/harness.ts` sets the worker up on it. Look at the drawing in
the shots that `npm run dev` writes.

The door is tested in `test/door.test.ts`: `createFakeFrameHost` from
`@builddog/extension-sdk/testing`, handed the worker's fake host as `main`,
runs the door's state and actions (`src/door/app.ts`) against the real
worker, and `selectNavRow`, `pressNavCreate` and `chooseNavMenu` press the
sidebar's rows as the window does. The drawing itself (`src/door/view.ts`) is
not run in the tests; load the extension with `npm run dev` to look at it.

## Rules

- Everything the extension adds is declared in `extension/extension.json`:
  the board's door, the MCP tools and the skill. The worker registers the
  door's methods and the tools that the manifest declares, and nothing else. Keep
  `tier` the least that carries what it declares, and `permissions` minimal:
  they are shown to the person installing, and BuildDog enforces many of
  them.
- The door draws only from what the worker answers. A change goes through
  one of the worker's `operate` methods, which runs an owner's operation
  that either does it or refuses with a sentence, and the door shows the
  sentence in BuildDog's toast. Whatever the door does to a task, it does in
  that task's own project.
- Agents are chats: start them with the conversation service in the worker.
  A chat that a person opens from the door is brought forward with the
  frame's `tabs.focus`.
  There is no terminal-agent API.
- Store data with `getModuleStorage(studio)` in the worker, never in files in
  the home folder. Reach secrets and GitHub through the brokers, never by
  holding a token.
- Text an agent or a web page produced is untrusted input: never evaluate it,
  and never let it choose a path, a URL or a command unchecked.
- Never commit `*.key` / `*.pem`.
