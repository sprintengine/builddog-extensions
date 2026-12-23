// The states that `builddog-extension check` opens the panel in, each on a worker
// activated afresh. A check cannot arrange a chat, so the drawn timelines are
// tested in `test/panel.test.ts`.

import { defineSurfaceCheck } from '@builddog/extension-sdk/testing'

export default defineSurfaceCheck({
  'no chat': {},
  'no workspace': { workspaceId: null },
  'looking only': {
    invoker: { clientId: 'phone-1', deviceName: 'A phone', grants: ['conversation:read', 'extension:read'] },
  },
})
