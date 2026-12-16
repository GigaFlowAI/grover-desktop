import { readdirSync } from 'node:fs'
import { MCP_FORMAT_READERS, mcpFormatReader } from '.'

// the adapter kit reads a launch plan's MCP config itself, with the reader for the format the
// descriptor declares. Each reader is one file here, named by its format; a format with no reader
// fails the kit, and adding one touches no contract file.

describe('MCP config format readers', () => {
  it('each reader file is registered under its own name, and each registered format has its file', () => {
    const files = readdirSync(__dirname)
      .filter((n) => n.endsWith('.ts') && n !== 'index.ts' && !n.endsWith('.spec.ts'))
      .map((n) => n.replace(/\.ts$/, ''))
      .sort()
    expect(Object.keys(MCP_FORMAT_READERS).sort()).toEqual(files)
  })

  it('a format nobody wrote a reader for fails, naming the file to add', () => {
    expect(() => mcpFormatReader('some-later-format')).toThrow(
      /src\/kits\/mcp-formats\/some-later-format\.ts/,
    )
  })

  it('claude-json reads the servers, transport and headers as written, and nothing else', () => {
    const read = mcpFormatReader('claude-json')
    const text = JSON.stringify({
      mcpServers: {
        grover: { type: 'http', url: 'https://x.example.test/mcp', headers: { A: '${T}' } },
        local: { command: 'tool' },
      },
    })
    expect(read(text)).toEqual([
      {
        name: 'grover',
        transport: 'http',
        url: 'https://x.example.test/mcp',
        headers: { A: '${T}' },
      },
      { name: 'local', transport: 'stdio', url: null, headers: {} },
    ])
    expect(read('not json')).toBeNull()
    expect(read(JSON.stringify({ other: 1 }))).toBeNull()
  })
})
