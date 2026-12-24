'use client'

// COND-184: the live preview beside the HTML source editor. It renders the way the viewer does (same sandbox,
// same CSP, through prepareHtmlDocument) but without the comment bridge or rail. Typing is debounced so the
// frame reloads once the text has been still for PREVIEW_DELAY_MS.

import { useEffect, useMemo, useState } from 'react'
import { HTML_FRAME_SANDBOX, prepareHtmlDocument } from '@/components/markdown/htmlDocument'

export const PREVIEW_DELAY_MS = 500

export function HtmlPreview({ html }: { html: string }) {
  const [shown, setShown] = useState(html)
  useEffect(() => {
    const t = setTimeout(() => setShown(html), PREVIEW_DELAY_MS)
    return () => clearTimeout(t)
  }, [html])
  const srcDoc = useMemo(() => prepareHtmlDocument(shown, {}), [shown])

  return (
    <>
      <div className="shrink-0 border-b border-border bg-muted/30 px-3 py-1 text-xs text-muted-foreground">Preview</div>
      <div className="relative min-h-0 flex-1 bg-white">
        <iframe
          srcDoc={srcDoc}
          sandbox={HTML_FRAME_SANDBOX}
          className="absolute inset-0 h-full w-full border-0"
          title="HTML preview"
        />
      </div>
    </>
  )
}
