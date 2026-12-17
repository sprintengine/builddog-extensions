// What the hidden page serves its worker: `request`, which runs one canvas
// operation, and `ping`, which the worker calls when it starts so that the
// page and its fonts are ready before the first tool call. Kept apart from the
// page's mount so that it can be tested without a document.

import type { HiddenPageHandlers } from '@builddog/extension-sdk'

import type { CanvasWorkerReport, CanvasWorkerRequest, CanvasWorkerResponse } from '../shared/worker-protocol'

export function createPageMethods(
  handleRequest: (request: CanvasWorkerRequest) => Promise<CanvasWorkerResponse>,
  ready: Promise<CanvasWorkerReport>,
): HiddenPageHandlers {
  return {
    // The report rides on every answer: the worker adds a warning to each
    // write that it makes while a scene font is missing. A request that
    // arrives before the fonts have landed waits for them.
    async request(params: unknown) {
      const report = await ready
      const response = await handleRequest(params as CanvasWorkerRequest)
      return { response, report }
    },
    async ping() {
      return { report: await ready }
    },
  }
}
