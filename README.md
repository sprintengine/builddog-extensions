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

This repository is also a catalogue. Its `catalogue.json` names each
extension's folder and pins each release, so it can be added to BuildDog as a
catalogue of its own.

Each folder is checked on its own: `npm ci` and then `npm run check` in the
folder, which CI runs for every folder on each push and pull request.
