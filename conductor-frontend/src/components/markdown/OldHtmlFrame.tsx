import { HTML_FRAME_SANDBOX, prepareHtmlDocument } from './htmlDocument'

/**
 * An old version of an HTML document in the viewer's isolated frame: the same sandbox (scripts run on an
 * opaque origin, never the app's), the same CSP and srcdoc preparation. No comment bridge, so it is read-only.
 */
export function OldHtmlFrame({ content, title }: { content: string; title: string }) {
  return (
    <iframe
      srcDoc={prepareHtmlDocument(content, { bridge: '' })}
      sandbox={HTML_FRAME_SANDBOX}
      className="h-[70vh] w-full rounded-lg border border-border"
      title={title}
    />
  )
}
