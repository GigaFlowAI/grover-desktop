import { z } from 'zod'
import type { McpServerEntry } from '.'

// `claude-json`: a JSON file whose `mcpServers` maps a name to `{type?, url?, headers?}` (Claude
// Code's `--mcp-config`). A server with no `type` is stdio.

const schema = z.object({
  mcpServers: z.record(
    z.string(),
    z.looseObject({
      type: z.string().optional(),
      url: z.string().optional(),
      headers: z.record(z.string(), z.string()).optional(),
    }),
  ),
})

export function claudeJson(text: string): readonly McpServerEntry[] | null {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  const parsed = schema.safeParse(json)
  if (!parsed.success) return null
  return Object.entries(parsed.data.mcpServers).map(([name, s]) => ({
    name,
    transport: s.type ?? 'stdio',
    url: s.url ?? null,
    headers: s.headers ?? {},
  }))
}
