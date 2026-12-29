import type { MainHost } from '@builddog/extension-sdk'

import { createDoor } from './door'
import { machineName, programFor, readThisMachine } from './reader'

export function activate(studio: MainHost): void {
  if (!studio.supports('surface-panels')) return
  const program = programFor(process.platform, process.arch, (path) => studio.getAssetPath(path))
  const { door, halt } = createDoor({ read: readThisMachine(program), name: machineName() })
  studio.registerPanels([door])
  studio.onShutdown(halt)
}
