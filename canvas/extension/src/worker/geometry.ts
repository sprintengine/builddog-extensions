// The worker's half of the hidden page: everything a canvas tool needs that
// only a document can do (turning skeletons into elements, binding arrows,
// importing a diagram, drawing a picture) is a call to the hidden page
// `geometry`, which BuildDog starts on the first call and keeps while the
// worker runs.

import type { MainHost } from '@builddog/extension-sdk'

import { isRecord } from '../shared/records'
import type { CanvasResult } from '../shared/types'
import { canvasFail, canvasOk } from '../shared/types'
import type {
  CanvasWorkerReport,
  CanvasWorkerRequest,
  CanvasWorkerRequestKind,
  CanvasWorkerSuccess,
} from '../shared/worker-protocol'

/** The hidden page's id in extension.json. */
export const GEOMETRY_PAGE = 'geometry'

/**
 * How long one call may take once the page is ready. An MCP tool has 30 s in
 * all, and a screenshot may make three calls, so each is held well under it.
 */
const GEOMETRY_TIMEOUT_MS = 20_000

/**
 * How long the call that wakes the page may wait. It is made when the worker
 * starts, so that the editor's cold start and its fonts are not paid inside
 * the first tool call.
 */
const WARM_TIMEOUT_MS = 60_000

/** A request as the service makes it: the page call adds the id. */
export type GeometryRequest = CanvasWorkerRequest extends infer R
  ? R extends CanvasWorkerRequest
    ? Omit<R, 'requestId'>
    : never
  : never

export type GeometrySuccessOf<K extends CanvasWorkerRequestKind> = Extract<CanvasWorkerSuccess, { kind: K }>

export type GeometryClient = {
  call<R extends GeometryRequest>(request: R): Promise<CanvasResult<GeometrySuccessOf<R['kind']>>>
  /** What the page said about its fonts when it last answered, or null before it has. */
  report(): CanvasWorkerReport | null
  /** Start the page and wait for its fonts, so that the first real call finds it ready. Never rejects. */
  warm(): Promise<void>
}

/** What the hidden page answers to `request`, and to `ping`. */
export type GeometryAnswer = { response: unknown; report?: CanvasWorkerReport }

let requestCount = 0

/** The geometry client for a worker: the hidden page, or a refusal that says why there is none. */
export function createGeometryClient(host: MainHost): GeometryClient {
  let lastReport: CanvasWorkerReport | null = null
  const available = () => host.supports('hiddenPages')
  return {
    report: () => lastReport,
    async warm() {
      if (!available()) return
      try {
        const answer = await host.hiddenPage(GEOMETRY_PAGE).call('ping', {}, { timeoutMs: WARM_TIMEOUT_MS })
        if (isRecord(answer) && isRecord(answer.report)) lastReport = answer.report as CanvasWorkerReport
      } catch (error) {
        console.warn(`The Canvas hidden page did not start: ${error instanceof Error ? error.message : String(error)}`)
      }
    },
    async call(request) {
      if (!available()) {
        return canvasFail(
          'worker_unavailable',
          'This BuildDog cannot run the Canvas extension’s hidden page, which draws and measures the board. It runs only where the desktop app runs. The tools that only read a board still work.',
        )
      }
      requestCount += 1
      let answer: unknown
      try {
        answer = await host
          .hiddenPage(GEOMETRY_PAGE)
          .call('request', { ...request, requestId: `r${requestCount}` }, { timeoutMs: GEOMETRY_TIMEOUT_MS })
      } catch (error) {
        const code = isRecord(error) && typeof error.code === 'string' ? error.code : ''
        const words = error instanceof Error ? error.message : String(error)
        return canvasFail(
          code === 'timeout' ? 'timeout' : 'worker_unavailable',
          `The Canvas hidden page did not answer: ${words}`,
        )
      }
      // Checked against the kind asked for, which is what makes the cast true.
      return readAnswer(answer, request.kind, (report) => {
        lastReport = report
      }) as CanvasResult<never>
    },
  }
}

/** The page's answer, checked: a success of the kind asked for, or the page's own failure. */
export function readAnswer<K extends CanvasWorkerRequestKind>(
  answer: unknown,
  kind: K,
  onReport: (report: CanvasWorkerReport) => void,
): CanvasResult<GeometrySuccessOf<K>> {
  if (!isRecord(answer) || !isRecord(answer.response)) {
    return canvasFail('worker_unavailable', 'The Canvas hidden page answered with nothing this worker can read.')
  }
  if (isRecord(answer.report)) onReport(answer.report as CanvasWorkerReport)
  const response = answer.response
  if (response.ok === false && isRecord(response.error) && typeof response.error.code === 'string') {
    return { ok: false, error: response.error as { code: never; message: string } }
  }
  if (response.ok !== true || response.kind !== kind) {
    return canvasFail('worker_unavailable', 'The Canvas hidden page answered a different question.')
  }
  return canvasOk(response as GeometrySuccessOf<K>)
}
