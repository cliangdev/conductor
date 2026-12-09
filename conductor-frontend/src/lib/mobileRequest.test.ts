import { describe, it, expect } from 'vitest'
import { isMobileRequest } from './mobileRequest'

const h = (o: Record<string, string>) => new Headers(o)

describe('isMobileRequest', () => {
  it('detects an iPhone', () => {
    expect(isMobileRequest(h({ 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' }))).toBe(true)
  })
  it('detects Android', () => {
    expect(isMobileRequest(h({ 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36' }))).toBe(true)
  })
  it('treats desktop Chrome as not mobile', () => {
    expect(isMobileRequest(h({ 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0 Safari/537.36' }))).toBe(false)
  })
  it('honours the client hint', () => {
    expect(isMobileRequest(h({ 'sec-ch-ua-mobile': '?1', 'user-agent': 'x' }))).toBe(true)
    expect(isMobileRequest(h({ 'sec-ch-ua-mobile': '?0', 'user-agent': 'x' }))).toBe(false)
  })
  it('is not mobile with no headers', () => {
    expect(isMobileRequest(h({}))).toBe(false)
  })
})
