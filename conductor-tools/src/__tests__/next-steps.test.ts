import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

describe('printNextSteps', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('outputs /conductor:prd', async () => {
    const { printNextSteps } = await import('../lib/next-steps.js')
    printNextSteps()

    const output = vi.mocked(console.log).mock.calls.flat().join('\n')
    expect(output).toContain('/conductor:prd')
  })

  it('says conductor start is optional, for self-hosted workflow jobs or web renders only (AC-P0-11.1)', async () => {
    const { printNextSteps } = await import('../lib/next-steps.js')
    printNextSteps()

    const output = vi.mocked(console.log).mock.calls.flat().join('\n')
    expect(output).toContain('conductor start')
    expect(output).toMatch(/optional/)
    expect(output).toMatch(/self-hosted workflow jobs or web renders/)
    expect(output).not.toMatch(/daemon|sync|watch/i)
  })
})
