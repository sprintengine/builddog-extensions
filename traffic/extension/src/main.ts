import type { MainHost } from '@builddog/extension-sdk'

import { createDoor } from './door'
import { machineName, readThisMachine } from './reader'

export function activate(studio: MainHost): void {
  if (!studio.supports('surface-panels')) return
  const { door, halt } = createDoor({ read: readThisMachine(studio.getAssetPath('bin/traffic-log')), name: machineName() })
  studio.registerPanels([door])
  studio.onShutdown(halt)
}
