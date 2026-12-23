# Intent graph — a BuildDog extension

This project is a BuildDog extension, written with
`@builddog/extension-sdk`. It never compiles against the app's source: the
SDK is the whole contract.

**Read first:** the extension guide. Call BuildDog's `extension.guide` tool
with topic `start`, or read the same topics in
`node_modules/@builddog/extension-sdk/guide/` after `npm install`; `panels`
and `components` matter most here. The type declarations in
`node_modules/@builddog/extension-sdk/dist/` are the authority on every
signature. What the extension is for is in `IDEA.md`.

## Layout

| Path | What it is |
| --- | --- |
| `extension/extension.json` | What the extension adds to BuildDog, its setting, and its permissions |
| `extension/src/main.ts` | `activate(studio)`, which starts the worker |
| `extension/src/panel.ts` | The panel: who looks at which chat, what is followed, and every action |
| `extension/src/layout.ts` | What the panel draws |
| `extension/src/log.ts` | What is held of a chat: the live part and the earlier pages |
| `extension/src/items.ts` | Turns steps, messages, replies and sub-agents into timeline items |
| `extension/src/window.ts` | Which part of a long chat is drawn, within the limits |
| `extension/src/detail.ts`, `diff.ts` | What opens for an item, cut to size, and an edit as a diff |
| `extension/src/quote.ts` | The words that Quote puts in the chat's message box |
| `extension/src/titles.ts` | Short titles that a model writes, when the setting is on |
| `extension/src/text.ts`, `size.ts` | Small helpers for words and for measuring data |
| `extension/src/graph.check.ts` | The states that `npm run check` opens the panel in |
| `test/` | The tests. `harness.ts` sets the worker up on the SDK's fake host |

## Commands

```sh
npm ci
node scripts/check-toolchain.mjs   # is this machine ready
npm run check        # run before calling anything done
npm test             # test/*.test.ts, loaded as BuildDog loads the source
npm run dev          # load extension/ into the running BuildDog, reload on save
npm run pack         # the folder to publish
```

## How it works

- BuildDog loads `extension/` as it is. Write only TypeScript whose types can
  be stripped, import relative files without an extension, and use the
  builders rather than JSX.
- BuildDog refuses what a viewer's action asks of it after the action has
  answered. Following a chat, the timers and the titles outlive an action, so
  they run as the worker's own work, in the `AsyncResource` that is made at
  activation. This is why the extension runs in the background.
- Own work runs as the owner. The panel therefore checks for itself that a
  paired device holds `conversation:read` before it shows anything.
- The shared model holds one timeline for each chat that somebody looks at.
  Each viewer's choice of chat, and the detail that it opened, are in its own
  `/view`. Every action is a view action, so a person who may only look can
  use the whole panel.
- A snapshot from `followSteps` replaces everything that is held, earlier
  pages too.
- The Timeline has `follow`, so it opens at its newest item and stays there.
  Only the item that is open in the detail is selected.
- `view` says which chat the panel was opened beside, and `leave` says when a
  viewer goes. A chat is followed for a few seconds after the last viewer went,
  which outlasts a connection that drops.
- "Show in chat" and "Quote" run in the client where the person presses, so
  the ids and the text are in the viewer's `/view`. BuildDog refuses a quote
  that is too long whole, so `quote.ts` cuts it to both of its limits.

## Rules

- Keep the panel plain: no field labels, no text that repeats what is
  visible, and no button for what pressing an item does.
- Never draw a step as failed because one of its calls failed, and never draw
  a dead end.
- The shared model stays within 448 KiB, a viewer's data within 32 KiB, and a
  timeline within 2,000 items. Say so in the panel when something was cut.
- Everything in a transcript, and everything that a model answers, is
  untrusted text. Never evaluate it, and never let it choose a path, an
  address or a command.
- Never commit `*.key` / `*.pem`.
