import type { JsonValue } from '@grover/device-protocol'
import { type ChatReader } from './reader'
import { callTool, toolList } from './tools'

// the Messages part's MCP server, as a function from one
// JSON-RPC message to its answer. It speaks the part of MCP a client needs (initialize, ping,
// tools/list, tools/call; notifications get no answer) and nothing else: there is no method that
// lists, sends, exports or writes anything beyond the four read tools. It is transport-free: the
// stdio loop (`stdio.ts`) carries messages in and out, and a spec drives it with the MCP SDK's own
// client.

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
export const SERVER_INFO = { name: 'grover-messages', version: '0.1.0' }

type Json = { [k: string]: JsonValue }
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

const error = (id: JsonValue, code: number, message: string): JsonValue => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
})

/** The answer to one message, or null for a notification (nothing is sent back). */
export function handleRpc(reader: ChatReader, message: unknown): JsonValue | null {
  if (!isObject(message) || message['jsonrpc'] !== '2.0' || typeof message['method'] !== 'string')
    return isObject(message) && message['id'] !== undefined
      ? error(message['id'], -32600, 'Invalid request')
      : null
  const id = message['id']
  if (id === undefined || id === null) return null
  if (typeof id !== 'string' && typeof id !== 'number')
    return error(null, -32600, 'Invalid request')
  const params = isObject(message['params']) ? message['params'] : {}
  switch (message['method']) {
    case 'initialize': {
      const asked = params['protocolVersion']
      const version = PROTOCOL_VERSIONS.includes(asked as string)
        ? (asked as string)
        : PROTOCOL_VERSIONS[0]!
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        },
      }
    }
    case 'ping':
      return { jsonrpc: '2.0', id, result: {} }
    case 'tools/list':
      return { jsonrpc: '2.0', id, result: { tools: toolList() as unknown as JsonValue } }
    case 'tools/call': {
      const name = params['name']
      if (typeof name !== 'string') return error(id, -32602, 'Unknown tool')
      const result = callTool(reader, name, params['arguments'])
      if (!result) return error(id, -32602, 'Unknown tool')
      return { jsonrpc: '2.0', id, result: result as unknown as JsonValue }
    }
    default:
      return error(id, -32601, 'Method not found')
  }
}
