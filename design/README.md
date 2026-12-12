# Design

Design is a BuildDog extension that shows the design systems that your
projects hold, and adds one to a project.

A design system is a folder with a `design-system.json`: its tokens, its
components with their HTML, CSS and notes, its patterns and its glyphs. Design
lists every project on the server that holds one, in its `design-system/`
folder or at its root, and draws the selected system in six tabs: colour,
type, spacing, components, patterns and glyphs. Every component is drawn in
the system's own CSS, in light or dark to follow your theme, and what arrived
since you last looked is marked new.

To add a system to a project, choose the project and a starting point: the
example that ships with Design, an empty system, or a copy of a system that is
already listed. Design writes it to `<project>/design-system/`. A project's
system can be replaced or removed from the same place.

When an agent or a chat starts in a project that holds a design system, it is
told where the system is and to follow it. That is the extension's
`agentContext` entry, and no code of Design runs for it.

Design opens in the desktop's own window. A paired window and a browser tab
show its row on the Extensions page, but not the door itself.

## Layout

| Path | What it is |
| --- | --- |
| `extension/extension.json` | What the extension is, what it adds and the permissions it asks for |
| `extension/src/main.ts` | The worker's entry: it registers the methods in `src/worker/` |
| `extension/src/worker/` | Reading a bundle, listing the projects that hold one, and adding, replacing and removing a project's system |
| `extension/src/door/` | The door, drawn with Preact in a frame. `vendor/` holds Preact's standalone build |
| `extension/src/contract.ts` | The methods between the door and the worker, and the shapes they carry |
| `extension/agent-context/design-system.md` | What an agent in a project with a design system is told |
| `extension/assets/` | The example system and the templates of an empty one |
| `test/` | Tests of the worker on the SDK's fake host, of the door's rules, and of the agent context |

## Commands

```sh
npm install
npm run check   # typecheck, lint, tests, then the extension as BuildDog loads it
npm run dev     # load extension/ into the running BuildDog and reload it on every save
npm run pack    # the folder to publish
```
