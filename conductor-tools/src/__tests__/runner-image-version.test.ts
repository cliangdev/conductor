import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'

const FIRST_HASH_SENDING_RELEASE = [0, 71, 0]

function parse(v: string): number[] {
  return v.split('.').map((n) => parseInt(n, 10))
}

function atLeast(a: number[], b: number[]): boolean {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return true
}

describe('runner image CLI pin', () => {
  it('TP-301: pins a conductor CLI version that sends base hashes (>= 0.71.0)', () => {
    const file = path.resolve(__dirname, '../../../runner-image/Dockerfile.claude-runner')
    const match = fs.readFileSync(file, 'utf8').match(/^ARG CONDUCTOR_TOOLS_VERSION=(\d+\.\d+\.\d+)$/m)
    expect(match).not.toBeNull()
    expect(atLeast(parse(match![1]), FIRST_HASH_SENDING_RELEASE)).toBe(true)
  })
})
