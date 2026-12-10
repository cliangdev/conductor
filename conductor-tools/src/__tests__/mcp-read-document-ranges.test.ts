import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createHash } from 'crypto'

vi.mock('../mcp/api.js', () => ({ apiGet: vi.fn() }))

import { handler, definition } from '../mcp/tools/documents/read.js'
import { TOOLS } from '../mcp/index.js'
import { apiGet } from '../mcp/api.js'
import type { Config } from '../mcp/config.js'

const mockGet = vi.mocked(apiGet)
const config = { apiKey: 'k', projectId: 'p1', apiUrl: 'http://x' } as Config
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

function serve(content: string) {
  mockGet.mockResolvedValueOnce({ id: 'd1', filename: 'a.html', contentType: 'text/html', content, contentHash: sha(content), updatedAt: 't' })
}
const read = (p: Record<string, unknown> = {}) => handler({ issueId: 'w1', filename: 'a.html', ...p }, config)
const size = (r: unknown) => JSON.stringify(r).length

beforeEach(() => mockGet.mockReset())

describe('read_document ranges', () => {
  it('TP-5 declares maxResultSizeChars and returns a 76 KB document whole and raw', async () => {
    expect(TOOLS.find((t) => t.name === 'read_document')).toMatchObject({ _meta: { 'anthropic/maxResultSizeChars': 150000 } })
    expect(definition._meta['anthropic/maxResultSizeChars']).toBe(150000)
    const doc = Array.from({ length: 1500 }, (_, i) => `<p>line ${i} ${'x'.repeat(40)}</p>`).join('\n') + '\n'
    expect(doc.length).toBeGreaterThan(75_000)
    serve(doc)
    const r = await read()
    expect(r.content).toBe(doc)
    expect(sha(r.content as string)).toBe(r.contentHash)
    expect(r.totalLines).toBe(1500)
    expect(r.partial).toBeUndefined()
  })

  it('TP-6 a 2.3 MB document returns under 150,000 characters with PARTIAL notice and totalLines', async () => {
    const doc = Array.from({ length: 30000 }, (_, i) => `<div class="row" id="r${i}">"quoted"\t${'y'.repeat(60)}</div>`).join('\n')
    expect(doc.length).toBeGreaterThan(2_000_000)
    serve(doc)
    const r = await read()
    expect(size(r)).toBeLessThanOrEqual(150_000)
    expect(r.partial).toBe(true)
    expect(r.totalLines).toBe(30000)
    expect(r.contentHash).toBe(sha(doc))
    expect(r.notice).toMatch(/PARTIAL/)
    const next = r.nextOffset as number
    expect(r.notice).toContain(`offset=${next}`)
    const lastShown = (r.content as string).split('\n').pop()!
    expect(lastShown.split('\t')[0]!.trim()).toBe(String(next - 1))
  })

  it('TP-6 a 2 MB single-line file returns a cut first line and says the tail is unreachable', async () => {
    serve('<html>' + 'z'.repeat(2_000_000))
    const r = await read()
    expect(size(r)).toBeLessThanOrEqual(150_000)
    expect(r.totalLines).toBe(1)
    expect(r.notice).toMatch(/cannot be read by line range/)
  })

  it('TP-7 offset 100, limit 50 returns numbered lines 100-149 and the whole hash', async () => {
    const doc = Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\n')
    serve(doc)
    const r = await read({ offset: 100, limit: 50 })
    const rows = (r.content as string).split('\n')
    expect(rows).toHaveLength(50)
    expect(rows[0]).toBe('   100\tline 100')
    expect(rows[49]).toBe('   149\tline 149')
    expect(r.contentHash).toBe(sha(doc))
    expect(r.totalLines).toBe(300)
    expect(r.partial).toBeUndefined()
  })

  it('ranged reads keep exact source text (CR, tabs, indentation)', async () => {
    serve('a\r\n\t  b  \r\nc\r\n')
    const r = await read({ offset: 1, limit: 2 })
    expect(r.content).toBe('     1\ta\r\n     2\t\t  b  \r')
    expect(r.totalLines).toBe(3)
  })

  it('counts lines: empty document 0, trailing newline adds none, no newline counts one', async () => {
    serve(''); expect((await read()).totalLines).toBe(0)
    serve('a\nb\n'); expect((await read()).totalLines).toBe(2)
    serve('a\nb'); expect((await read()).totalLines).toBe(2)
  })

  it('TP-8 a line over 10,000 characters is cut in a ranged read, with a notice, without splitting a surrogate pair', async () => {
    const long = 'a'.repeat(9_999) + '😀' + 'b'.repeat(500)
    serve(`short\n${long}\nend`)
    const r = await read({ offset: 1 })
    const rows = (r.content as string).split('\n')
    expect(rows[1]).toBe(`     2\t${'a'.repeat(9_999)}`)
    expect(rows[2]).toBe('     3\tend')
    expect(r.notice).toMatch(/Line\(s\) 2 exceed 10000/)
  })

  it('a huge limit still keeps the serialized result under 150,000', async () => {
    const doc = Array.from({ length: 50000 }, (_, i) => `"${i}"\t\\`).join('\n')
    serve(doc)
    const r = await read({ offset: 1, limit: 1_000_000 })
    expect(size(r)).toBeLessThanOrEqual(150_000)
    expect(r.partial).toBe(true)
  })

  it('TP-78 offset past the last line returns an empty range with totalLines', async () => {
    serve('a\nb')
    const r = await read({ offset: 99 })
    expect(r.content).toBe('')
    expect(r.totalLines).toBe(2)
    expect(r.notice).toMatch(/past the last line/)
  })

  it('TP-78 refuses zero, negative and non-integer offset/limit in the schema and the handler', async () => {
    const props = definition.inputSchema.properties
    expect(props.offset).toMatchObject({ type: 'integer', minimum: 1 })
    expect(props.limit).toMatchObject({ type: 'integer', minimum: 1 })
    for (const bad of [{ limit: 0 }, { limit: -1 }, { offset: 0 }, { offset: -3 }, { offset: 1.5 }, { limit: '5' }]) {
      await expect(read(bad)).rejects.toThrow(/integer of 1 or more/)
    }
    expect(mockGet).not.toHaveBeenCalled()
  })
})
