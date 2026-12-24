'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { readPersistedString, writePersisted } from '@/lib/persisted'
import {
  Bold,
  Code,
  ChevronDown,
  Heading,
  Image as ImageIcon,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
  Quote,
  Redo2,
  Strikethrough,
  Table,
  Undo2,
} from 'lucide-react'
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { ConfirmModal } from '@/components/ui/confirm-modal'
import { useToast } from '@/components/ui/toast'
import { DesktopOnlyNotice } from '@/components/ui/desktop-only-notice'
import { useIsDesktop } from '@/lib/useBreakpoint'
import { useEditorChrome } from '@/contexts/EditorChromeContext'
import { ResizableSplit } from '@/components/ui/ResizableSplit'
import { apiErrorMessage } from '@/lib/api'
import type { ApiError } from '@/lib/api'

const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** A version of the text and the hash a save names as its base. */
export interface DocVersion {
  content: string
  hash: string
  /** Set when the save created a new document ("Save as a new document"): the id it has. */
  documentId?: string
}

export interface DocEditorProps {
  /** The preview starts a new line at every line break, as the page that shows this text does. */
  softBreaks?: boolean
  initialContent: string
  initialHash: string
  title: string
  canEdit: boolean
  /**
   * Saves `value` over the version named by `baseHash`. Rejects with an error whose `status` is 409 when that
   * version is no longer the latest (any other rejection is shown as a failed save).
   */
  save: (value: string, baseHash: string) => Promise<DocVersion>
  /** Loads the latest saved version, for "Reload" and "Replace with mine" after a conflict. */
  loadLatest: () => Promise<DocVersion>
  /** Uploads an image and returns its markdown snippet. Image upload is offered only when this is given. */
  uploadImage?: (file: File) => Promise<{ markdownSnippet: string }>
  onSaved: (saved: DocVersion) => void
  onCancel: () => void
  /** Offer the app-wide fullscreen toggle (button and shortcuts). Embedded editors turn it off. Default true. */
  allowFullscreen?: boolean
  /**
   * Creates the document afresh with `value` (no base version). When given, a 409 that names no newer version
   * means the document was deleted: the editor offers "Save as a new document" (this) or Discard.
   */
  createNew?: (value: string) => Promise<DocVersion>
  /** Told whenever the editor starts or stops holding unsaved changes (and false when it goes away). */
  onDirtyChange?: (dirty: boolean) => void
  /** Told the text and the base hash a save would name, whenever either changes (for keeping a browser draft). */
  onTextChange?: (value: string, baseHash: string, dirty: boolean) => void
  /**
   * Put this text in the editor and save it over `baseHash` (a restored draft). The object's identity is the
   * request: pass a new one to restore again. The unsaved-changes comparison stays with the version opened.
   */
  restore?: { content: string; baseHash: string } | null
  /**
   * Edit the text in this source editor instead of the Markdown textarea and preview (HTML documents). The
   * editor shows the text it is given and reports each change; Save, conflicts, deletion and the unsaved-changes
   * report work as they do for Markdown.
   */
  renderSource?: (props: { value: string; onChange: (value: string) => void; readOnly: boolean }) => React.ReactNode
}

// ─── Text manipulation helpers ─────────────────────────────────────────────────

function insertAtCursor(
  ta: HTMLTextAreaElement,
  before: string,
  after: string,
  selectPlaceholder?: [number, number], // [start, end] relative to `before`
): string {
  const start = ta.selectionStart
  const end = ta.selectionEnd
  const val = ta.value
  const selected = val.slice(start, end)
  const next = val.slice(0, start) + before + selected + after + val.slice(end)
  requestAnimationFrame(() => {
    if (selectPlaceholder) {
      ta.setSelectionRange(start + selectPlaceholder[0], start + selectPlaceholder[1])
    } else {
      ta.setSelectionRange(start + before.length, start + before.length + selected.length)
    }
    ta.focus()
  })
  return next
}

function prependLine(ta: HTMLTextAreaElement, prefix: string): string {
  const start = ta.selectionStart
  const val = ta.value
  const lineStart = val.lastIndexOf('\n', start - 1) + 1
  const next = val.slice(0, lineStart) + prefix + val.slice(lineStart)
  const newCursor = start + prefix.length
  requestAnimationFrame(() => { ta.setSelectionRange(newCursor, newCursor); ta.focus() })
  return next
}

function insertBlock(ta: HTMLTextAreaElement, block: string): string {
  const pos = ta.selectionStart
  const val = ta.value
  const needsNewline = pos > 0 && val[pos - 1] !== '\n'
  const prefix = needsNewline ? '\n' : ''
  const next = val.slice(0, pos) + prefix + block + '\n' + val.slice(pos)
  const newCursor = pos + prefix.length + block.length + 1
  requestAnimationFrame(() => { ta.setSelectionRange(newCursor, newCursor); ta.focus() })
  return next
}

function readBoolPref(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback
  const v = readPersistedString(key, '')
  return v === '' ? fallback : v === 'true'
}

// ─── Toolbar primitives ────────────────────────────────────────────────────────

function Sep() {
  return <span className="w-px h-5 bg-border mx-1 shrink-0" aria-hidden />
}

interface TbBtnProps {
  icon: React.ElementType
  title: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
}

function TbBtn({ icon: Icon, title, onClick, disabled, active }: TbBtnProps) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      disabled={disabled}
      className={`h-8 w-8 flex items-center justify-center rounded transition-colors shrink-0
        ${active ? 'bg-accent text-accent-foreground' : 'text-foreground hover:bg-accent hover:text-accent-foreground'}
        disabled:opacity-40 disabled:cursor-not-allowed`}
    >
      <Icon className="h-4 w-4" />
    </button>
  )
}

// ─── Component ─────────────────────────────────────────────────────────────────

export function DocEditor({
  initialContent,
  initialHash,
  title,
  canEdit,
  save,
  loadLatest,
  uploadImage: uploadImageRequest,
  onSaved,
  onCancel,
  allowFullscreen = true,
  createNew,
  onDirtyChange,
  onTextChange,
  restore,
  renderSource,
  softBreaks,
}: DocEditorProps) {
  const isDesktop = useIsDesktop()
  const [value, setValue] = useState(initialContent)
  // The version this editing session started from: its text (for "unsaved changes") and its hash (what a save
  // names as its base, so a newer version saved meanwhile is refused instead of overwritten).
  const [loaded, setLoaded] = useState({ content: initialContent, hash: initialHash })
  const [conflictOpen, setConflictOpen] = useState(false)
  // The newer version's hash the refused save reported, when it did: "Replace with mine" saves over exactly it.
  const [conflictHash, setConflictHash] = useState<string | null>(null)
  const [deletedOpen, setDeletedOpen] = useState(false)
  const saveButtonRef = useRef<HTMLButtonElement>(null)
  // While a save or a reload runs the text cannot change: a save closes the editor when it returns, and anything
  // typed after it was sent would go with it. A successful save stays busy, as the owner closes the editor.
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false)

  const [previewCollapsed, setPreviewCollapsedState] = useState(() =>
    readBoolPref('doc_editor_preview_collapsed', false),
  )
  const [toolbarCollapsed, setToolbarCollapsedState] = useState(() =>
    readBoolPref('doc_editor_toolbar_collapsed', false),
  )

  // Undo/redo history
  const historyRef = useRef<string[]>([initialContent])
  const historyIdxRef = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [canUndo, setCanUndo] = useState(false)
  const [canRedo, setCanRedo] = useState(false)

  // A restored draft replaces the text; it keeps the version opened for the unsaved-changes check but saves over the draft's base.
  useEffect(() => {
    if (!restore) return
    /* eslint-disable react-hooks/set-state-in-effect -- applying a request from the parent */
    setValue(restore.content)
    setLoaded((l) => ({ content: l.content, hash: restore.baseHash }))
    setCanUndo(false)
    setCanRedo(false)
    /* eslint-enable react-hooks/set-state-in-effect */
    historyRef.current = [restore.content]
    historyIdxRef.current = 0
  }, [restore])

  function pushHistory(v: string) {
    const idx = historyIdxRef.current
    const hist = historyRef.current.slice(0, idx + 1)
    if (hist[hist.length - 1] === v) return
    hist.push(v)
    historyRef.current = hist
    historyIdxRef.current = hist.length - 1
    setCanUndo(hist.length > 1)
    setCanRedo(false)
  }

  function applyAndRecord(next: string) {
    if (saving) return
    setValue(next)
    pushHistory(next)
  }

  function undo() {
    if (saving || historyIdxRef.current <= 0) return
    historyIdxRef.current--
    const v = historyRef.current[historyIdxRef.current]
    setValue(v)
    setCanUndo(historyIdxRef.current > 0)
    setCanRedo(true)
  }

  function redo() {
    if (saving || historyIdxRef.current >= historyRef.current.length - 1) return
    historyIdxRef.current++
    const v = historyRef.current[historyIdxRef.current]
    setValue(v)
    setCanUndo(true)
    setCanRedo(historyIdxRef.current < historyRef.current.length - 1)
  }

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const v = e.target.value
    setValue(v)
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => pushHistory(v), 500)
  }

  const { fullscreen, setFullscreen } = useEditorChrome()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { showToast } = useToast()

  function setPreviewCollapsed(v: boolean) {
    setPreviewCollapsedState(v)
    writePersisted('doc_editor_preview_collapsed', String(v))
  }
  function setToolbarCollapsed(v: boolean) {
    setToolbarCollapsedState(v)
    writePersisted('doc_editor_toolbar_collapsed', String(v))
  }

  // ── Toolbar actions ──────────────────────────────────────────────────────────

  function applyWrap(before: string, after: string) {
    if (!textareaRef.current) return
    applyAndRecord(insertAtCursor(textareaRef.current, before, after))
  }

  function applyPrepend(prefix: string) {
    if (!textareaRef.current) return
    applyAndRecord(prependLine(textareaRef.current, prefix))
  }

  function applyCodeBlock() {
    if (!textareaRef.current) return
    const ta = textareaRef.current
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd)
    if (selected.includes('\n') || selected === '') {
      applyAndRecord(insertBlock(ta, '```\n' + (selected || '') + '\n```'))
    } else {
      applyAndRecord(insertAtCursor(ta, '`', '`'))
    }
  }

  function applyLink() {
    if (!textareaRef.current) return
    const ta = textareaRef.current
    const selected = ta.value.slice(ta.selectionStart, ta.selectionEnd)
    const before = selected ? `[${selected}](` : '[link text]('
    const placeholderStart = before.indexOf('(') + 1
    applyAndRecord(insertAtCursor(ta, before, ')', [placeholderStart, before.length]))
  }

  function applyTable() {
    if (!textareaRef.current) return
    applyAndRecord(insertBlock(textareaRef.current,
      '| Column 1 | Column 2 | Column 3 |\n| -------- | -------- | -------- |\n|          |          |          |',
    ))
  }

  // ── Keyboard shortcuts ───────────────────────────────────────────────────────

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey
      const inEditor = document.activeElement === textareaRef.current

      if (inEditor && mod) {
        if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return }
        if ((e.key === 'y') || (e.key === 'z' && e.shiftKey)) { e.preventDefault(); redo(); return }
        if (!e.shiftKey) {
          if (e.key === 'b') { e.preventDefault(); applyWrap('**', '**'); return }
          if (e.key === 'i') { e.preventDefault(); applyWrap('_', '_'); return }
          if (e.key === 'k') { e.preventDefault(); applyLink(); return }
          if (e.key === '`') { e.preventDefault(); applyCodeBlock(); return }
        }
        if (e.shiftKey) {
          if (e.key === 'X' || e.key === 'x') { e.preventDefault(); applyWrap('~~', '~~'); return }
          if (e.key === '7') { e.preventDefault(); applyPrepend('1. '); return }
          if (e.key === '8') { e.preventDefault(); applyPrepend('- '); return }
          if (e.key === '9') { e.preventDefault(); applyPrepend('> '); return }
        }
        return
      }

      if (!allowFullscreen) return
      if (e.key === 'Escape' && fullscreen) { setFullscreen(false); return }
      if (e.key === 'F11') { e.preventDefault(); setFullscreen(!fullscreen); return }
      if (mod && e.shiftKey && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); setFullscreen(!fullscreen) }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fullscreen, setFullscreen, allowFullscreen, canUndo, canRedo, saving],
  )

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [handleKeyDown])

  // ── Image upload ─────────────────────────────────────────────────────────────

  async function uploadImage(file: File) {
    if (!uploadImageRequest || saving) return
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      showToast('Invalid file type. Allowed: PNG, JPEG, GIF, WebP', 'error')
      return
    }
    setUploading(true)
    try {
      const data = await uploadImageRequest(file)
      // Inject a default width: ![alt](url) → ![alt|400](url)
      const snippet = data.markdownSnippet.replace(/^!\[([^\]]*)\]/, '![$1|400]')
      if (textareaRef.current) {
        applyAndRecord(insertAtCursor(textareaRef.current, snippet, ''))
      }
    } catch (err) {
      showToast(apiErrorMessage(err, 'Image upload failed'), 'error')
    } finally {
      setUploading(false)
    }
  }

  useEffect(() => {
    if (!canEdit) onCancel()
  }, [canEdit, onCancel])

  const isDirty = value !== loaded.content
  useEffect(() => {
    onDirtyChange?.(isDirty)
  }, [isDirty, onDirtyChange])
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])
  useEffect(() => {
    onTextChange?.(value, loaded.hash, isDirty)
  }, [value, loaded.hash, isDirty, onTextChange])

  if (!canEdit) return null

  function handleCancel() {
    if (isDirty) {
      setDiscardConfirmOpen(true)
      return
    }
    onCancel()
  }

  function confirmDiscard() {
    setDiscardConfirmOpen(false)
    onCancel()
  }

  async function handleSave() {
    setSaving(true)
    try {
      const updated = await save(value, loaded.hash)
      onSaved(updated)
    } catch (err) {
      setSaving(false)
      const { status, currentContentHash } = err as Partial<ApiError> & { currentContentHash?: string }
      if (status === 409 && !currentContentHash && createNew) {
        setDeletedOpen(true)
      } else if (status === 409) {
        setConflictHash(currentContentHash || null)
        setConflictOpen(true)
      } else {
        showToast(apiErrorMessage(err, 'Failed to save document'), 'error')
      }
    }
  }

  /** Reload: drop my edits and start again from the newer version. */
  async function handleConflictReload() {
    setSaving(true)
    try {
      const latest = await loadLatest()
      const content = latest.content
      setLoaded({ content, hash: latest.hash })
      setValue(content)
      historyRef.current = [content]
      historyIdxRef.current = 0
      setCanUndo(false)
      setCanRedo(false)
      setConflictOpen(false)
      setConflictHash(null)
    } catch (err) {
      showToast(apiErrorMessage(err, 'Failed to reload document'), 'error')
    } finally {
      setSaving(false)
    }
  }

  /** Replace with mine: save over the newer version, which stays in the doc's history. */
  async function handleConflictReplace() {
    setSaving(true)
    try {
      const base = conflictHash ?? (await loadLatest()).hash
      const updated = await save(value, base)
      setConflictOpen(false)
      onSaved(updated)
    } catch (err) {
      setSaving(false)
      const { status, currentContentHash } = err as Partial<ApiError> & { currentContentHash?: string }
      if (status !== 409) {
        setConflictOpen(false)
        showToast(apiErrorMessage(err, 'Failed to save document'), 'error')
      } else if (!currentContentHash && createNew) {
        // Deleted since the prompt opened.
        setConflictOpen(false)
        setDeletedOpen(true)
      } else {
        // Another save won the race again: the prompt stays open for a fresh choice, over that newer version.
        setConflictHash(currentContentHash || null)
      }
    }
  }

  /** Escape on a refusal prompt: back to the editor with my text. The Save button was disabled while it saved, so it is focused by hand. */
  function dismissRefusal() {
    setConflictOpen(false)
    setDeletedOpen(false)
    setTimeout(() => saveButtonRef.current?.focus(), 0)
  }

  /** The document was deleted underneath: create it again with my text. A refusal keeps the text for another try. */
  async function handleSaveAsNew() {
    if (!createNew) return
    setSaving(true)
    try {
      const created = await createNew(value)
      setDeletedOpen(false)
      onSaved(created)
    } catch (err) {
      setSaving(false)
      setDeletedOpen(false)
      const status = (err as Partial<ApiError>).status
      showToast(
        status === 409 || status === 428
          ? `A document named ${title} now exists. Copy your text, then reload.`
          : apiErrorMessage(err, 'Failed to save document'),
        'error',
      )
    }
  }

  // ── Toolbar contents ─────────────────────────────────────────────────────────

  const toolbarItems = (
    <>
      {/* Undo / Redo */}
      <TbBtn icon={Undo2} title="Undo (⌘Z)" onClick={undo} disabled={!canUndo} />
      <TbBtn icon={Redo2} title="Redo (⌘Y)" onClick={redo} disabled={!canRedo} />
      <Sep />

      {/* Inline formatting */}
      <TbBtn icon={Bold} title="Bold (⌘B)" onClick={() => applyWrap('**', '**')} />
      <TbBtn icon={Italic} title="Italic (⌘I)" onClick={() => applyWrap('_', '_')} />

      {/* Heading dropdown */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title="Heading"
            className="h-8 px-1.5 flex items-center gap-0.5 rounded text-foreground hover:bg-accent hover:text-accent-foreground transition-colors shrink-0"
          >
            <Heading className="h-4 w-4" />
            <ChevronDown className="h-3 w-3 opacity-60" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem className="cursor-pointer text-2xl font-bold leading-tight" onClick={() => applyPrepend('# ')}>Heading 1</DropdownMenuItem>
          <DropdownMenuItem className="cursor-pointer text-xl font-bold leading-tight" onClick={() => applyPrepend('## ')}>Heading 2</DropdownMenuItem>
          <DropdownMenuItem className="cursor-pointer text-lg font-bold leading-tight" onClick={() => applyPrepend('### ')}>Heading 3</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <TbBtn icon={Strikethrough} title="Strikethrough (⌘⇧X)" onClick={() => applyWrap('~~', '~~')} />
      <Sep />

      {/* Lists */}
      <TbBtn icon={List} title="Bullet list (⌘⇧8)" onClick={() => applyPrepend('- ')} />
      <TbBtn icon={ListOrdered} title="Numbered list (⌘⇧7)" onClick={() => applyPrepend('1. ')} />
      <TbBtn icon={ListChecks} title="Task list" onClick={() => applyPrepend('- [ ] ')} />
      <Sep />

      {/* Block elements */}
      <TbBtn icon={Quote} title="Blockquote (⌘⇧9)" onClick={() => applyPrepend('> ')} />
      <TbBtn icon={Code} title="Code block (⌘`)" onClick={applyCodeBlock} />
      <TbBtn icon={Table} title="Insert table" onClick={applyTable} />
      <Sep />

      {/* Insert */}
      <TbBtn icon={Link} title="Link (⌘K)" onClick={applyLink} />
      {uploadImageRequest && (
        <>
          <button
            type="button"
            title="Upload image"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="h-8 w-8 flex items-center justify-center rounded text-foreground hover:bg-accent hover:text-accent-foreground transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <ImageIcon className="h-4 w-4" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0]
              if (file) uploadImage(file)
              e.target.value = ''
            }}
          />
        </>
      )}
    </>
  )

  const collapsedToolbarItems = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="Formatting tools"
          className="h-8 w-8 flex items-center justify-center rounded text-foreground hover:bg-accent hover:text-accent-foreground transition-colors"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-44">
        <DropdownMenuItem className="cursor-pointer" onClick={undo} disabled={!canUndo}>Undo (⌘Z)</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={redo} disabled={!canRedo}>Redo (⌘Y)</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer font-bold" onClick={() => applyWrap('**', '**')}>Bold (⌘B)</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer italic" onClick={() => applyWrap('_', '_')}>Italic (⌘I)</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer line-through" onClick={() => applyWrap('~~', '~~')}>Strikethrough</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('# ')}>Heading 1</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('## ')}>Heading 2</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('### ')}>Heading 3</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('- ')}>Bullet list</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('1. ')}>Numbered list</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('- [ ] ')}>Task list</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer" onClick={() => applyPrepend('> ')}>Blockquote</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={applyCodeBlock}>Code block</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="cursor-pointer" onClick={applyLink}>Link (⌘K)</DropdownMenuItem>
        <DropdownMenuItem className="cursor-pointer" onClick={applyTable}>Table</DropdownMenuItem>
        {uploadImageRequest && (
          <DropdownMenuItem className="cursor-pointer" onClick={() => fileInputRef.current?.click()}>
            {uploading ? 'Uploading…' : 'Image…'}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  // ── Render ───────────────────────────────────────────────────────────────────

  if (!isDesktop) {
    return (
      <div className="flex flex-col h-full">
        <div className="border-b border-border bg-background px-4 py-3 shrink-0 space-y-3">
          <span className="block text-sm font-medium text-foreground truncate">{title}</span>
          <DesktopOnlyNotice />
        </div>
        <div data-testid="doc-readonly" className="flex-1 overflow-y-auto p-4">
          {renderSource ? <pre className="whitespace-pre-wrap break-words font-mono text-sm">{value}</pre> : <MarkdownRenderer softBreaks={softBreaks} content={value} />}
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="border-b border-border bg-background px-4 sm:px-6 py-3 shrink-0">
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground flex-1 min-w-0 truncate">
            <Pencil className="h-3.5 w-3.5 shrink-0" />
            Editing: {title}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <Button variant="outline" size="sm" onClick={handleCancel} disabled={saving}>Cancel</Button>
            <Button ref={saveButtonRef} size="sm" onClick={handleSave} disabled={saving || uploading}>{saving ? 'Saving…' : 'Save'}</Button>
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <div className="border-b border-border bg-background px-3 py-1 shrink-0 flex items-center gap-0 overflow-x-auto">
        {renderSource ? null : toolbarCollapsed ? collapsedToolbarItems : toolbarItems}

        {/* Chrome controls pinned right */}
        <div className="ml-auto flex items-center gap-0 shrink-0 pl-2 border-l border-border ml-2">
          {allowFullscreen && (
            <TbBtn
              icon={fullscreen ? Minimize2 : Maximize2}
              title={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen (F11)'}
              onClick={() => setFullscreen(!fullscreen)}
            />
          )}
          {!renderSource && (
            <>
              <TbBtn
                icon={MoreHorizontal}
                title={toolbarCollapsed ? 'Expand toolbar' : 'Collapse toolbar'}
                onClick={() => setToolbarCollapsed(!toolbarCollapsed)}
              />
              <TbBtn
                icon={previewCollapsed ? PanelRightOpen : PanelRightClose}
                title={previewCollapsed ? 'Show preview' : 'Hide preview'}
                onClick={() => setPreviewCollapsed(!previewCollapsed)}
              />
            </>
          )}
        </div>
      </div>

      {/* Editor panes */}
      {renderSource ? (
        <div className="flex min-h-0 flex-1 flex-col">{renderSource({ value, onChange: setValue, readOnly: saving })}</div>
      ) : (
      <ResizableSplit
        storageKey="doc_editor_pane_split"
        defaultFraction={0.5}
        min={240}
        rightCollapsed={previewCollapsed}
        left={
          <>
            <div className="px-3 py-1 text-xs text-muted-foreground bg-muted/30 border-b border-border shrink-0">
              Markdown
            </div>
            <textarea
              ref={textareaRef}
              value={value}
              readOnly={saving}
              onChange={handleChange}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                const file = e.dataTransfer.files[0]
                if (file && ALLOWED_IMAGE_TYPES.includes(file.type)) uploadImage(file)
              }}
              className="flex-1 resize-none p-4 font-mono text-sm bg-background text-foreground focus:outline-none"
              spellCheck={false}
              placeholder="Write markdown here…"
            />
          </>
        }
        right={
          <>
            <div className="px-3 py-1 text-xs text-muted-foreground bg-muted/30 border-b border-border shrink-0">
              Preview
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <MarkdownRenderer softBreaks={softBreaks} content={value} />
            </div>
          </>
        }
      />
      )}

      <ConfirmModal
        open={conflictOpen}
        title="This doc changed since you opened it"
        description="Someone saved a newer version while you were editing."
        cancelLabel="Reload"
        confirmLabel="Replace with mine"
        busy={saving}
        onConfirm={handleConflictReplace}
        onCancel={handleConflictReload}
        onDismiss={dismissRefusal}
      >
        <p className="text-sm text-muted-foreground">
          Reload to see their changes, or replace them with yours. Replacing saves yours as a new version; the
          newer version stays in history.
        </p>
      </ConfirmModal>

      <ConfirmModal
        open={deletedOpen}
        title="This document was deleted"
        description="Someone deleted it while you were editing."
        cancelLabel="Save as a new document"
        confirmLabel="Discard"
        busy={saving}
        onConfirm={() => { setDeletedOpen(false); onCancel() }}
        onCancel={handleSaveAsNew}
        onDismiss={dismissRefusal}
      >
        <p className="text-sm text-muted-foreground">
          Save your text as a new document with the same name, or discard it.
        </p>
      </ConfirmModal>

      <ConfirmModal
        open={discardConfirmOpen}
        title="Discard unsaved changes?"
        description="This can't be undone."
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        onConfirm={confirmDiscard}
        onCancel={() => setDiscardConfirmOpen(false)}
      >
        <p className="text-sm text-muted-foreground">
          Your changes to &ldquo;{title}&rdquo; will be lost.
        </p>
      </ConfirmModal>
    </div>
  )
}
