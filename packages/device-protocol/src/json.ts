// Parsed, bounded JSON: what a frame carries where the protocol leaves the shape open (a tool's
// input schema, a JSON-RPC message). Never `unknown`.
export type JsonPrimitive = string | number | boolean | null
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }
