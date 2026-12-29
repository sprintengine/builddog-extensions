# BuildDog extensions

BuildDog's own extensions, each in a folder of its own. Every folder is an
extension project: the extension that BuildDog installs is in its
`extension/` folder, and the rest is what it takes to check and test it.

| Folder | Extension |
| --- | --- |
| [`design/`](design) | Design: the design systems that your projects hold, drawn in light and dark, and a way to add one to a project |
| [`sprint-engine/`](sprint-engine) | Sprint Engine: a task board that agents keep up to date themselves, and that starts agents on the tasks you mark Ready |
| [`reviews/`](reviews) | Reviews: agents review a change and report what they find, and you decide what happens to each finding |
| [`canvas/`](canvas) | Canvas: boards that you and your agents draw on together, one Canvas for the whole machine |
| [`intent-graph/`](intent-graph) | Intent graph: what a chat's agent did and why, step by step as it happens, beside the chat |
| [`traffic/`](traffic) | Traffic: what every app on your computers is doing, with each machine's processor, graphics, memory, disks and network side by side |

This repository is also a catalogue. Its `catalogue.json` names each
extension's folder and pins each release, so it can be added to BuildDog as a
catalogue of its own.

Each folder is checked on its own: `npm ci` and then `npm run check` in the
folder, which CI runs for every folder on each push and pull request.

## Releasing an extension

1. Raise the version in the extension's `extension/extension.json` and
   `package.json`, and merge that to `main`.
2. Run the **Sign a release** workflow on `main` and choose the extension. It
   runs the extension's checks, signs its files, and pushes the signed commit
   as a tag, such as `design-v1.1.3`.
3. Check out the tag, run `npx --no-install builddog-extension release-entry extension`
   in the extension's folder, and list the entry that it prints.

The signature, `extension.sig`, is on the tag and never on `main`. It covers
every file, so the next edit on `main` would make it invalid, and BuildDog
refuses to run an extension whose signature does not match its files.

BuildDog knows the key that signs these extensions, and shows them as verified.
