// The worker. BuildDog loads this file in a Node process of its own on the
// server that hosts the extension, and calls `activate` with a `studio`.
//
// It reads design systems out of the projects that the server knows, writes
// a new one into a project, and keeps when the person last looked at each.
// `activate` only registers the methods: every read happens in a call.

import type { MainHost } from '@builddog/extension-sdk'

import type { DesignMethods } from './contract'
import { type DesignOptions, designMethods } from './worker/methods'

export function activate(studio: MainHost, options: DesignOptions = {}): void {
  studio.registerMethods<DesignMethods>(designMethods(studio, options))
}
