import { claudeJson } from './claude-json'

// The MCP config readers the adapter kit uses to read a launch plan's config file itself, rather
// than take the adapter's word for it. One file per format, named by the format's id (the
// descriptor's `mcp.configFormat`), and one line here. Adding a format touches no contract.

/** One MCP server a config file declares. */
export interface McpServerEntry {
  readonly name: string
  readonly transport: string
  readonly url: string | null
  /** Header values as written (an env reference stays a reference). */
  readonly headers: Readonly<Record<string, string>>
}

/** The servers a config file declares, or null when the text is not in that format. */
export type McpFormatReader = (text: string) => readonly McpServerEntry[] | null

export const MCP_FORMAT_READERS: Readonly<Record<string, McpFormatReader>> = {
  'claude-json': claudeJson,
}

/** The reader for a declared format; a format with no reader fails, naming the file to add. */
export function mcpFormatReader(format: string): McpFormatReader {
  const read = Object.hasOwn(MCP_FORMAT_READERS, format) ? MCP_FORMAT_READERS[format] : undefined
  if (!read)
    throw new Error(
      `no reader for MCP config format ${JSON.stringify(format)}: add src/kits/mcp-formats/${format}.ts and its line in src/kits/mcp-formats/index.ts`,
    )
  return read
}
