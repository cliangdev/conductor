import { randomBytes } from 'crypto'

/** Per-login secret the web page must echo back; stops other pages/hosts injecting a key. */
export function newLoginState(): string {
  return randomBytes(32).toString('base64url')
}

export function buildLoginUrl(frontendUrl: string, port: number, state: string): string {
  return `${frontendUrl}/auth/cli-login?port=${port}&state=${state}`
}
