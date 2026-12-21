import {
  canvasInputsResult,
  folderResult,
  isCanvasInputsMethod,
  isFolderMethod,
  isViewMethod,
  viewResult,
} from '@grover/device-protocol'
import {
  DESKTOP_VENDOR,
  METHOD_NOT_FOUND,
  inboundMessageSchema,
  toolsCallParamsSchema,
  toolsList,
  type DeviceNotification,
  type ToolCallResult,
} from '../../contracts/device'
import type { Log } from '../compose'
import type { CanvasInputs } from '../canvas-apps/canvas-inputs'
import type { FolderReader } from '../folder/folder-reader'
import type { Gate } from './limits'
import { outcomeOf, stepNotification, summaryOf } from './notify'
import type { Tools } from './tools'
import type { ViewHost } from './view'

// the relayed MCP methods. The desktop
// answers `initialize`, `ping`, `tools/list` and `tools/call` for its tab tools; any other method
// is `method_not_found` (-32601). A request without an `id` is a notification and gets no reply.

const INVALID_REQUEST = -32600
const INVALID_PARAMS = -32602
const DEFAULT_PROTOCOL = '2025-06-18'

export type RpcAnswer = Record<string, unknown>

export interface RpcDeps {
  readonly tools: Tools
  readonly gate: Gate
  readonly version: string
  readonly log: Log
  /** A `step` or other notification, sent up. */
  readonly notify: (n: DeviceNotification) => void
  /** A step began or ended on a tab (the acting rate of frames). */
  readonly stepping?: (tab: string, on: boolean) => void
  /**
   * the view host. Its methods are `tools/call`s the device never lists; they
   * share the call limits and send no `step` notice (a view page is not a work tab).
   */
  readonly view?: ViewHost
  /**
   * `folder.read`, the server's read of an agent session's
   * folder. Held methods like the view's: never listed, the call limits shared, no `step` notice.
   */
  readonly folder?: FolderReader
  /**
   * `canvas.inputs`, the server's placement of an ask's files
   * in a shared session's folder. A held method like the folder's: never listed, the call limits
   * shared, no `step` notice.
   */
  readonly inputs?: CanvasInputs
}

export interface Rpc {
  /** The JSON-RPC answer to one message from the API, or null when it needs none. */
  handle(message: unknown, callId: string): Promise<RpcAnswer | null>
}

const error = (id: string | number, code: number, message: string): RpcAnswer => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
})
const refused = (code: string): ToolCallResult => ({
  content: [{ type: 'text', text: JSON.stringify({ code }) }],
  isError: true,
})

export function createRpc(d: RpcDeps): Rpc {
  async function call(
    name: string,
    args: Record<string, unknown>,
    callId: string,
  ): Promise<ToolCallResult> {
    const argTab = typeof args['tab'] === 'string' ? args['tab'] : undefined
    const step = (
      tab: string | undefined,
      state: 'started' | 'settled' | 'failed',
      code?: string,
    ): void => {
      // `tab_list` is about no tab; there is nothing to say about one. A view page's id gets no
      // step either (to a work-tab tool it is a tab nobody opened).
      if (!tab || d.view?.isViewTab(tab)) return
      d.notify(
        stepNotification({
          tab,
          callId: callId.slice(0, 100),
          tool: name.slice(0, 60),
          state,
          summary: summaryOf(name, args, d.tools.masker(tab)).slice(0, 300),
          ...(code ? { code } : {}),
          ...outcomeOf(name, state, args),
        }),
      )
    }
    const limited = await d.gate.run(async () => {
      step(argTab, 'started')
      if (argTab) d.stepping?.(argTab, true)
      try {
        return await d.tools.call(name, args)
      } finally {
        if (argTab) d.stepping?.(argTab, false)
      }
    })
    if (limited.kind !== 'done') {
      step(argTab, 'failed', limited.kind)
      return refused(limited.kind)
    }
    const { result, tab, code } = limited.value
    step(tab ?? argTab, result.isError ? 'failed' : 'settled', code)
    return result
  }

  return {
    async handle(message, callId) {
      const parsed = inboundMessageSchema.safeParse(message)
      if (!parsed.success) {
        const id = (message as { id?: unknown } | null)?.id
        return typeof id === 'string' || typeof id === 'number'
          ? error(id, INVALID_REQUEST, 'invalid_request')
          : null
      }
      const m = parsed.data
      if (!('id' in m)) return null // `notifications/initialized` and the like
      const ok = (result: unknown): RpcAnswer => ({ jsonrpc: '2.0', id: m.id, result })
      switch (m.method) {
        case 'initialize': {
          const asked = m.params?.['protocolVersion']
          return ok({
            protocolVersion: typeof asked === 'string' ? asked : DEFAULT_PROTOCOL,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: DESKTOP_VENDOR, version: d.version },
          })
        }
        case 'ping':
          return ok({})
        case 'tools/list':
          return ok({ tools: toolsList() })
        case 'tools/call': {
          const p = toolsCallParamsSchema.safeParse(m.params ?? {})
          if (!p.success) return error(m.id, INVALID_PARAMS, 'invalid_params')
          if (isViewMethod(p.data.name)) {
            if (!d.view) return error(m.id, METHOD_NOT_FOUND, 'method_not_found')
            const view = d.view
            const name = p.data.name
            const args = p.data.arguments
            const limited = await d.gate.run(() => view.call(name, args))
            return ok(
              limited.kind === 'done' ? limited.value : viewResult({ code: limited.kind }, true),
            )
          }
          if (isFolderMethod(p.data.name)) {
            if (!d.folder) return error(m.id, METHOD_NOT_FOUND, 'method_not_found')
            const folder = d.folder
            const name = p.data.name
            const args = p.data.arguments
            const limited = await d.gate.run(() => folder.call(name, args))
            return ok(
              limited.kind === 'done' ? limited.value : folderResult({ code: limited.kind }, true),
            )
          }
          if (isCanvasInputsMethod(p.data.name)) {
            if (!d.inputs) return error(m.id, METHOD_NOT_FOUND, 'method_not_found')
            const inputs = d.inputs
            const name = p.data.name
            const args = p.data.arguments
            const limited = await d.gate.run(() => inputs.call(name, args))
            return ok(
              limited.kind === 'done'
                ? limited.value
                : canvasInputsResult({ code: limited.kind }, true),
            )
          }
          return ok(await call(p.data.name, p.data.arguments, callId))
        }
        default:
          return error(m.id, METHOD_NOT_FOUND, 'method_not_found')
      }
    },
  }
}
