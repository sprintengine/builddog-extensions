# BuildDog extensions

BuildDog's own extensions, each in a folder of its own. Every folder is an
extension project: the extension that BuildDog installs is in its
`extension/` folder, and the rest is what it takes to check and test it.

| Folder | Extension |
| --- | --- |
| [`design/`](design) | Design: the design systems that your projects hold, drawn in light and dark, and a way to add one to a project |

This repository is also a catalogue. Its `catalogue.json` names each
extension's folder and pins each release, so it can be added to BuildDog as a
catalogue of its own.

Each folder is checked on its own: `npm ci` and then `npm run check` in the
folder, which CI runs for every folder on each push and pull request.
