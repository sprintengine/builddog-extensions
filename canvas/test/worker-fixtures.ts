// The worker on the SDK's fake host, with its hidden page standing in.
//
// The hidden page's own code runs here (its served methods, the request
// handler, the edit and layout logic), with the editor package swapped for a
// stub bridge, because the real one needs a document, a canvas and fonts.
// Every message between the door and the worker is measured against the
// 64 KiB that a frame message may carry.

import assert from 'node:assert/strict'

import type { ExtensionDoorNav, HiddenPageStudio } from '@builddog/extension-sdk'
import { createFakeMainHost, type FakeMainHost, mountHiddenPage } from '@builddog/extension-sdk/testing'

import type { CanvasEditorBridge } from '../extension/src/geometry/editorBridge'
import { createRequestHandler } from '../extension/src/geometry/handleRequest'
import { createPageMethods } from '../extension/src/geometry/serve'
import type { LibrarySkeleton } from '../extension/src/geometry/skeletonMap'
import { activate } from '../extension/src/main'
import type { CanvasWorkerRequest } from '../extension/src/shared/worker-protocol'
import type { CanvasElement } from '../extension/src/shared/types'
import { manifest } from './manifest'

/** What a frame message may carry. */
export const FRAME_MESSAGE_MAX = 64 * 1024

type Built = Record<string, unknown>

function defaults(): Built {
  return {
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    index: null,
    roundness: null,
    seed: 1,
    isDeleted: false,
    link: null,
    locked: false,
    boundElements: null,
    updated: 1,
  }
}

/**
 * A converter with the shipped one's habits that matter to the worker: it
 * keeps the ids it is given, and a `label` becomes a text element bound to
 * its shape.
 */
function convert(skeletons: LibrarySkeleton[], newId: () => string): CanvasElement[] {
  const out: Built[] = []
  for (const skeleton of skeletons) {
    const { label, start: _start, end: _end, children: _children, ...rest } = skeleton as Record<string, unknown>
    const id = typeof rest.id === 'string' ? rest.id : newId()
    const element: Built = {
      ...defaults(),
      width: 100,
      height: 100,
      ...rest,
      id,
      version: typeof rest.version === 'number' ? rest.version : 1,
      versionNonce: typeof rest.versionNonce === 'number' ? rest.versionNonce : 1,
    }
    out.push(element)
    if (label && typeof label === 'object') {
      const source = label as Record<string, unknown>
      const labelId = typeof source.id === 'string' ? source.id : newId()
      const text = String(source.text ?? '')
      out.push({
        ...defaults(),
        autoResize: false,
        lineHeight: 1.25,
        ...source,
        id: labelId,
        type: 'text',
        containerId: id,
        text,
        originalText: text,
        version: 1,
        versionNonce: 1,
        x: Number(element.x ?? 0) + 5,
        y: Number(element.y ?? 0) + 5,
        width: Math.max(10, text.length * 10),
        height: 25,
        fontSize: 20,
        textAlign: 'center',
        verticalAlign: 'middle',
      })
      element.boundElements = [{ id: labelId, type: 'text' }]
    }
  }
  return out as unknown as CanvasElement[]
}

export type StubBridgeOptions = {
  /** How many bytes of picture `exportImage` draws. */
  imageBytes?: number
}

export function stubBridge(options: StubBridgeOptions = {}): CanvasEditorBridge {
  let ids = 0
  let nonce = 1_000
  const newId = () => {
    ids += 1
    return `el${String(ids).padStart(4, '0')}`
  }
  return {
    newId,
    nonce: () => {
      nonce += 1
      return nonce
    },
    now: () => 1_700_000_000_000,
    convert: (skeletons) => convert(skeletons, newId),
    convertFresh: (skeletons) =>
      convert(
        skeletons.map((skeleton) => ({ ...skeleton, id: undefined }) as LibrarySkeleton),
        newId,
      ),
    restoreScene: (scene) => {
      const source = scene as { elements?: unknown; files?: unknown }
      const elements = Array.isArray(source.elements) ? (source.elements as CanvasElement[]) : []
      const files = source.files && typeof source.files === 'object' ? (source.files as Record<string, unknown>) : {}
      return { elements, files }
    },
    exportImage: async (request) => {
      const bytes = options.imageBytes ?? 300
      return {
        data: Buffer.alloc(bytes, 7).toString('base64'),
        mimeType: request.format === 'png' ? 'image/png' : 'image/jpeg',
        width: Math.min(request.maxEdge, 640),
        height: Math.min(request.maxEdge, 480),
      }
    },
    parseMermaid: async () => ({
      elements: [
        { type: 'rectangle', x: 0, y: 0, width: 160, height: 80, label: { text: 'Start' } },
        { type: 'rectangle', x: 0, y: 200, width: 160, height: 80, label: { text: 'End' } },
      ] as unknown as LibrarySkeleton[],
      files: {},
    }),
  }
}

export type WorkerFixture = {
  main: FakeMainHost
  /** The methods that the worker called on the hidden page, in order. */
  pageCalls: string[]
  /** Each list that the worker set for the door's sidebar and BuildDog took, in order. */
  navs: ExtensionDoorNav[]
  /** Run before the page handles each request, to arrange what happens while it is away. */
  beforeRequest: { current: ((request: CanvasWorkerRequest) => Promise<void>) | null }
  read<T>(method: string, params: unknown): Promise<T>
  operate<T>(method: string, params: unknown): Promise<T>
  /** A door method's answer, refusal included. */
  answer(kind: 'read' | 'operate', method: string, params: unknown): Promise<{ ok: boolean; code?: string; result?: unknown }>
  tool(name: string, args?: Record<string, unknown>): Promise<{ structured: Record<string, unknown>; isError: boolean; content: unknown[] }>
  dispose(): void
}

function size(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value ?? null), 'utf8')
}

export async function workerFixture(options: StubBridgeOptions & { now?: () => number } = {}): Promise<WorkerFixture> {
  const now = options.now ?? (() => Date.now())
  const pageCalls: string[] = []
  const beforeRequest: WorkerFixture['beforeRequest'] = { current: null }
  const handle = createRequestHandler(stubBridge(options))
  // The page's served methods, mounted as BuildDog mounts a hidden page. The
  // real entry also mounts the editor, which needs a document.
  const page = await mountHiddenPage(
    {
      mount(_root: unknown, studio: HiddenPageStudio) {
        const methods = createPageMethods(
          async (request) => {
            if (beforeRequest.current) await beforeRequest.current(request)
            return handle(request)
          },
          Promise.resolve({ loaded: ['Excalifont'], missing: [], errors: [] }),
        )
        const counted = Object.fromEntries(
          Object.entries(methods).map(([name, method]) => [
            name,
            (params: unknown) => {
              pageCalls.push(name)
              return method(params)
            },
          ]),
        )
        studio.serve(counted)
      },
    },
    { id: 'geometry' },
  )
  const main = createFakeMainHost({ manifest, now, hiddenPages: { geometry: page } })
  const navs: ExtensionDoorNav[] = []
  const setDoorNav = main.host.setDoorNav.bind(main.host)
  main.host.setDoorNav = async (door, nav) => {
    await setDoorNav(door, nav)
    navs.push(structuredClone(main.doorNavs.get(door) as ExtensionDoorNav))
  }
  activate(main.host, { now })
  await main.startup()

  async function answer(kind: 'read' | 'operate', method: string, params: unknown) {
    assert.ok(size(params) <= FRAME_MESSAGE_MAX, `${method} was sent ${size(params)} bytes`)
    const got = await (kind === 'read'
      ? main.methods.read(method as never, params as never)
      : main.methods.operate(method as never, params as never))
    assert.ok(size(got) <= FRAME_MESSAGE_MAX, `${method} answered ${size(got)} bytes`)
    return got as { ok: boolean; code?: string; result?: unknown }
  }

  async function expectOk<T>(kind: 'read' | 'operate', method: string, params: unknown): Promise<T> {
    const got = await answer(kind, method, params)
    assert.equal(got.ok, true, got.ok ? '' : `${method}: ${JSON.stringify(got)}`)
    return got.result as T
  }

  return {
    main,
    pageCalls,
    navs,
    beforeRequest,
    answer,
    read: (method, params) => expectOk('read', method, params),
    operate: (method, params) => expectOk('operate', method, params),
    async tool(name, args = {}) {
      const result = await main.tools.call(name, args)
      return {
        structured: (result.structuredContent ?? {}) as Record<string, unknown>,
        isError: result.isError === true,
        content: result.content,
      }
    },
    dispose: () => main.dispose(),
  }
}
