'use client'

// COND-182: the code editor for an HTML Work Item document. It shows the text as it is and hands back exactly
// what is in the editor: no formatting, no validation. Monaco works on "\n" internally and may rewrite line
// endings, so the document's own line ending is detected once and put back on every change.

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { detectMac } from '@/components/ui/shortcut-kbd'

const Editor = dynamic(() => import('@monaco-editor/react').then((m) => m.default), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-muted-foreground">Loading editor...</div>,
})

export type LineEnding = '\n' | '\r\n'

/** The line ending `text` uses: CRLF when most of its line breaks are CRLF, otherwise LF. */
export function detectLineEnding(text: string): LineEnding {
  const crlf = (text.match(/\r\n/g) ?? []).length
  const lf = (text.match(/\n/g) ?? []).length - crlf
  return crlf > lf ? '\r\n' : '\n'
}

/** `text` with every line break written as `ending`. */
export function applyLineEnding(text: string, ending: LineEnding): string {
  return text.replace(/\r\n|\n/g, ending)
}

/** Monaco's "Tab moves focus" shortcut: Ctrl+M, but Ctrl+Shift+M on a Mac. */
export function tabFocusShortcut(isMac: boolean): string {
  return isMac ? 'Ctrl+Shift+M' : 'Ctrl+M'
}

export function monacoTheme(resolvedTheme: string | undefined): 'vs' | 'vs-dark' {
  // resolvedTheme is undefined before mount; default to dark rather than flashing light.
  return resolvedTheme === 'light' ? 'vs' : 'vs-dark'
}

interface HtmlSourceEditorProps {
  value: string
  onChange: (value: string) => void
  label: string
  /** The text cannot change (a save is running). */
  readOnly?: boolean
}

export function HtmlSourceEditor({ value, onChange, label, readOnly = false }: HtmlSourceEditorProps) {
  const { resolvedTheme } = useTheme()
  // The line ending of the text the editor was opened with: kept for the whole session.
  // Known only after mount: `navigator` does not exist while rendering on the server.
  const [isMac, setIsMac] = useState(false)
  useEffect(() => setIsMac(detectMac()), [])
  const [ending] = useState(() => detectLineEnding(value))

  return (
    <>
      <div className="shrink-0 border-b border-border bg-muted/30 px-3 py-1 text-xs text-muted-foreground">
        HTML source. Press {tabFocusShortcut(isMac)} to let Tab move focus out of the editor.
      </div>
      <div className="min-h-0 flex-1">
        <Editor
          height="100%"
          language="html"
          value={value}
          theme={monacoTheme(resolvedTheme)}
          onChange={(next) => onChange(applyLineEnding(next ?? '', ending))}
          options={{
            minimap: { enabled: false },
            fontSize: 13,
            scrollBeyondLastLine: false,
            wordWrap: 'on',
            tabSize: 2,
            ariaLabel: label,
            readOnly,
            formatOnPaste: false,
            formatOnType: false,
          }}
        />
      </div>
    </>
  )
}
