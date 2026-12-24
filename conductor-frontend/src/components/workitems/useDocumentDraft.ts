'use client'

// COND-185: the Work Item document editor keeps its unsaved text in this browser (never on the server), so a closed
// tab, a sleeping laptop or a dropped connection does not lose it. A draft names the base hash it started from; a
// restored draft saves against that hash, so a document that changed meanwhile still goes through the conflict dialog.

import { useCallback, useEffect, useRef, useState } from 'react'
import { clearPersisted, readPersistedJSON, writePersistedJSON } from '@/lib/persisted'

export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const WRITE_DELAY_MS = 750
const FUTURE_SLACK_MS = 60_000

export interface DocumentDraft {
  version: 1
  text: string
  /** The document hash the text was typed over. */
  baseHash: string
  /** Epoch milliseconds of the last change. */
  savedAt: number
}

/** Keyed by user and document: one account's draft is never offered to another, and a rename keeps the key. */
export function documentDraftKey(userId: string, documentId: string): string {
  return `doc_draft_${userId}_${documentId}`
}

const DRAFT_PREFIX = 'doc_draft_'

// Set by sign-out: a debounced write or an unmount flush from the editor that was open must not re-create a draft
// after storage was cleared. Lifted when the next session starts.
let draftsLocked = false
let swept = false

function draftKeys(): string[] {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (k && k.startsWith(DRAFT_PREFIX)) keys.push(k)
  }
  return keys
}

/** Sign-out: removes every document draft in this browser (not only the signed-out user's) and blocks later writes. */
export function clearAllDocumentDrafts(): void {
  draftsLocked = true
  try {
    draftKeys().forEach((k) => localStorage.removeItem(k))
  } catch { /* private browsing */ }
}

/** The id of the user whose session this browser holds, or null when nobody is signed in (also after an expiry). */
function storedUserId(): string | null {
  try {
    const raw = localStorage.getItem('user')
    const id: unknown = raw ? (JSON.parse(raw) as { id?: unknown }).id : null
    return typeof id === 'string' ? id : null
  } catch {
    return null
  }
}

/**
 * Another user's session replaced this tab's: every draft that is not theirs goes, and this tab stops writing
 * (an editor still open here belongs to the old user).
 */
export function dropDraftsForNewUser(userId: string): void {
  draftsLocked = true
  clearDocumentDraftsNotOwnedBy(userId)
}

/** A different user signed in: every draft that is not theirs goes. Does not lock writes. */
export function clearDocumentDraftsNotOwnedBy(userId: string): void {
  const own = `${DRAFT_PREFIX}${userId}_`
  try {
    draftKeys().filter((k) => !k.startsWith(own)).forEach((k) => localStorage.removeItem(k))
  } catch { /* private browsing */ }
}

/** The document was deleted: its stored draft goes with it (the key is per user and document). */
export function removeDocumentDraft(userId: string, documentId: string): void {
  try { localStorage.removeItem(documentDraftKey(userId, documentId)) } catch { /* private browsing */ }
}

/** A save of `text` finished after its editor was left: drops the stored draft only if it is that same text. */
export function removeSavedDraft(userId: string | null | undefined, documentId: string, text: string): void {
  if (!userId) return
  const key = documentDraftKey(userId, documentId)
  if (readFreshDraft(key)?.text === text) clearPersisted(key)
}

/** A new session started: drafts may be written again. */
export function allowDocumentDrafts(): void {
  draftsLocked = false
}

/** Once per app load: drops drafts older than the max age or that are not valid drafts. Touches `doc_draft_` keys only. */
export function sweepStaleDocumentDrafts(): void {
  if (swept) return
  swept = true
  try {
    for (const k of draftKeys()) {
      const raw = localStorage.getItem(k)
      let keep = false
      try {
        const v: unknown = raw === null ? null : JSON.parse(raw)
        keep = isDraft(v) && Date.now() - v.savedAt <= DRAFT_MAX_AGE_MS
      } catch { /* unparseable: dropped */ }
      if (!keep) localStorage.removeItem(k)
    }
  } catch { /* private browsing */ }
}

/** Test seam: lets a test run the once-per-load sweep again. */
export function resetDraftSweepForTests(): void {
  swept = false
}

function isDraft(v: unknown): v is DocumentDraft {
  if (!v || typeof v !== 'object') return false
  const d = v as Record<string, unknown>
  return (
    d.version === 1 &&
    typeof d.text === 'string' &&
    typeof d.baseHash === 'string' &&
    typeof d.savedAt === 'number' &&
    // A time far in the future would never expire.
    Number.isFinite(d.savedAt) &&
    d.savedAt <= Date.now() + FUTURE_SLACK_MS
  )
}

function readFreshDraft(key: string): DocumentDraft | null {
  const draft = readPersistedJSON<DocumentDraft | null>(key, null, isDraft)
  if (!draft) return null
  if (Date.now() - draft.savedAt > DRAFT_MAX_AGE_MS) {
    clearPersisted(key)
    return null
  }
  return draft
}

export interface UseDocumentDraft {
  /** The stored draft found when the editor opened and not yet restored or discarded. */
  offer: DocumentDraft | null
  /** Reports the editor's text: kept (debounced) while it differs from what was loaded, forgotten when it matches again. */
  track: (text: string, baseHash: string, dirty: boolean) => void
  /** Removes the stored draft (the person discards it). */
  clear: () => void
  /** Discards the offered draft and starts keeping what was typed while it was on offer. */
  discardOffer: () => void
  /** The text was saved: removes this session's draft, but never an older one still on offer. */
  saved: () => void
  /** Closes the offer without touching storage (Restore: the text is now tracked as the editor's own). */
  closeOffer: () => void
}

export function useDocumentDraft(userId: string | null | undefined, documentId: string): UseDocumentDraft {
  const key = userId ? documentDraftKey(userId, documentId) : null
  const [offer, setOffer] = useState<DocumentDraft | null>(() => (key ? readFreshDraft(key) : null))
  const pending = useRef<DocumentDraft | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const wrote = useRef(false)
  // While an offer is open the stored draft is the person's to restore or discard: nothing is written over it.
  const offerOpen = useRef(offer !== null)
  useEffect(() => { offerOpen.current = offer !== null }, [offer])
  // The last text reported while the offer was open, which was not stored.
  const heldBack = useRef<{ text: string; baseHash: string } | null>(null)

  const cancelTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }, [])

  const flush = useCallback(() => {
    cancelTimer()
    // Checked at the write, so no order of events gets past it: a different stored user means the text is not
    // this session's to keep. Nobody stored (an expired session) still writes: the same person comes back.
    const stored = storedUserId()
    if (stored && stored !== userId) draftsLocked = true
    if (key && pending.current && !draftsLocked) {
      writePersistedJSON(key, pending.current)
      wrote.current = true
    }
    pending.current = null
  }, [key, userId, cancelTimer])

  const clear = useCallback(() => {
    cancelTimer()
    pending.current = null
    wrote.current = false
    heldBack.current = null
    offerOpen.current = false
    if (key) clearPersisted(key)
    setOffer(null)
  }, [key, cancelTimer])

  const track = useCallback((text: string, baseHash: string, dirty: boolean) => {
    if (!key) return
    if (offerOpen.current) {
      heldBack.current = dirty ? { text, baseHash } : null
      return
    }
    if (!dirty) {
      // Typed back to the original: drop what this session wrote, but never an untouched offered draft.
      if (pending.current || wrote.current) {
        cancelTimer()
        pending.current = null
        wrote.current = false
        clearPersisted(key)
      }
      return
    }
    pending.current = { version: 1, text, baseHash, savedAt: Date.now() }
    cancelTimer()
    timer.current = setTimeout(flush, WRITE_DELAY_MS)
  }, [key, flush, cancelTimer])

  const closeOffer = useCallback(() => {
    offerOpen.current = false
    wrote.current = true // the stored draft is this session's own from here on
    heldBack.current = null
    setOffer(null)
  }, [])

  const saved = useCallback(() => {
    if (!offerOpen.current) clear()
    heldBack.current = null
  }, [clear])

  const discardOffer = useCallback(() => {
    const typed = heldBack.current
    clear()
    if (typed) track(typed.text, typed.baseHash, true)
  }, [clear, track])

  // Closing the tab or leaving the editor must not lose the last words typed inside the debounce window.
  useEffect(() => {
    window.addEventListener('pagehide', flush)
    return () => {
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [flush])

  return { offer, track, clear, discardOffer, saved, closeOffer }
}
