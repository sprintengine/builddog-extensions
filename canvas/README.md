# Canvas

Canvas is a BuildDog extension: boards that you and your agents draw on
together in the Excalidraw editor.

There is one Canvas for the whole machine. Its boards belong to no project,
so every chat reaches the same boards, and they are kept in the extension's
own data folder on this computer. The Canvas door opens from its glyph on the
app rail. The sidebar lists the boards, the one that changed last at the top,
with a row that makes a new board and Rename and Delete on each row's menu.
The board that is selected fills the door. When Canvas is on several of the
person's machines, BuildDog shows one Canvas door, and its sidebar lists each
machine's boards under the machine's name. A new board is made on the machine
that the person is at.

Agents draw through the `canvas_*` tools: `canvas_list`, `canvas_open`,
`canvas_describe`, `canvas_find`, `canvas_edit`, `canvas_layout`,
`canvas_import` and `canvas_screenshot`. They name a board by its name or its
id. The `canvas` skill tells them how to draw a board that is worth looking
at, and how to bring in the boards that BuildDog kept for each project before
Canvas became an extension.

The person and an agent can draw on one board at the same time. Their changes
are merged shape by shape, and the person always wins a shape that both of
them touch. A change from an agent waits while the person is in the middle of
a gesture, and never lands on the person's undo stack.

## How it is put together

The worker keeps the boards. Each board is an `.excalidraw` file, and a small
index holds each board's id, name, element count and when it last changed.
The worker also sets the door's list in the sidebar (`studio.setDoorNav`),
so that BuildDog can list a machine's boards without loading its page. It
sets the list when it starts and before each call that changed a board
answers, and it works the list out again once a minute, so that the time
beside each board stays right.

A frame's messages are at most 64 KiB, and a frame sends at most 120 of them
in ten seconds. So the door asks the worker only for what changed since the
revision that it holds, and it sends only the elements that the worker does
not hold as they are. A value too large for one message travels in pieces
(`extension/src/shared/transfer.ts`). The worker tells every open door that a
board moved, and each door fetches the change when the person is not holding
the board.

Everything that needs a document, such as measuring a label, fastening an
arrow, importing a Mermaid diagram or drawing a picture, runs in a hidden
page that only the worker calls. The worker wakes it when it starts, so that
the editor's cold start is not paid inside an agent's first tool call. Where
BuildDog cannot run a hidden page, the tools that only read a board still
work, and the others say why they cannot.

## Layout

| Path | What it is |
| --- | --- |
| `extension/extension.json` | What the extension is, what it adds and the permissions it asks for |
| `extension/src/main.ts` | The worker's entry: the store, the door's methods, the tools, the door's list in the sidebar, and waking the hidden page |
| `extension/src/worker/` | The board store, the service that merges and writes boards, the door's methods and the agents' tools |
| `extension/src/door/` | The door: the editor, what it does when a row is pressed, and the sync with the worker, drawn with React |
| `extension/src/geometry/` | The hidden page: the editor mounted off-screen, and the edit, layout, import and picture operations |
| `extension/src/shared/` | What the worker, the door and the page share: the sidebar's rows, the merge, the skeleton format, describe, find, lint, the file format and the transfers |
| `extension/src/vendor/` | Excalidraw 0.18.1 with React and its fonts, and the Mermaid importer, bundled as ES modules |
| `extension/skills/canvas/` | The skill that agents are given |
| `extension/assets/canvas.svg` | The door's glyph on the app rail |
| `scripts/vendor-excalidraw.mjs` | Builds `extension/src/vendor/` from the packages in `node_modules` |
| `test/` | Tests of the shared logic, the page's operations, the worker on the SDK's fake host, and the door's rules |

The bundle leaves out three things. The CJK font family is not inlined, so
Chinese, Japanese and Korean text is drawn in a fallback face. The editor's
other languages are left out, so it is in English. Saving an image from the
editor's menu is switched off, because a frame cannot download a file.

## Commands

```sh
npm install
npm run check    # typecheck, lint, tests, then the extension as BuildDog loads it
npm run vendor   # rebuild extension/src/vendor/ after changing the editor's version
npm run dev      # load extension/ into the running BuildDog and reload it on every save
npm run pack     # the folder to publish
```
