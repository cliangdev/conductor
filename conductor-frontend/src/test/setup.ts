import '@testing-library/jest-dom'

// jsdom has no matchMedia. Default to a 1280px-wide desktop viewport: width queries are evaluated
// against that width, every other media feature (reduced motion, hover, ...) reports no match.
const STUB_VIEWPORT_WIDTH = 1280
function stubMatches(query: string): boolean {
  const conditions = query.split(/\band\b/i).map((c) => c.trim()).filter(Boolean)
  return conditions.every((c) => {
    const m = /\((min|max)-width:\s*([\d.]+)px\)/i.exec(c)
    if (!m) return false
    const px = Number(m[2])
    return m[1].toLowerCase() === 'min' ? STUB_VIEWPORT_WIDTH >= px : STUB_VIEWPORT_WIDTH <= px
  })
}
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: stubMatches(query),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}
