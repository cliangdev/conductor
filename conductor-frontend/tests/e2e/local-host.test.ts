import { describe, expect, it } from 'vitest'
import { assertLocalUrl, isLocalUrl } from './local-host'

describe('isLocalUrl', () => {
  it.each([
    'http://localhost:8080',
    'http://localhost',
    'https://localhost:3000/app',
    'http://127.0.0.1:8090',
    'http://[::1]:3000',
    'HTTP://LOCALHOST:3000',
  ])('accepts %s', (url) => expect(isLocalUrl(url)).toBe(true))

  it.each([
    'http://localhost.evil.com',
    'http://localhost@evil.com',
    'http://localhost:80@evil.com:8080',
    'http://evil.com/localhost',
    'http://evil.com?x=http://localhost',
    'http://127.0.0.1.evil.com',
    'http://127.0.0.2:8080',
    'https://conductor.example.com',
    'ftp://localhost',
    'localhost:8080',
    'file:///etc/passwd',
    '',
  ])('refuses %s', (url) => expect(isLocalUrl(url)).toBe(false))
})

describe('assertLocalUrl', () => {
  it('returns a local URL and names the setting when refusing', () => {
    expect(assertLocalUrl('PW_BACKEND', 'http://localhost:8090')).toBe('http://localhost:8090')
    expect(() => assertLocalUrl('PW_BACKEND', 'http://localhost@evil.com')).toThrow(/PW_BACKEND.*not a local address/)
  })
})
