const MOBILE_UA = /Mobi|Android|iPhone|iPod/i

/** True when the request comes from a phone, by the `Sec-CH-UA-Mobile` client hint or the User-Agent. */
export function isMobileRequest(headers: { get(name: string): string | null }): boolean {
  if (headers.get('sec-ch-ua-mobile') === '?1') return true
  return MOBILE_UA.test(headers.get('user-agent') ?? '')
}
