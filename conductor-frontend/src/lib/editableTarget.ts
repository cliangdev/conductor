/**
 * Elements that take typed text. A page-level single-key shortcut (F, j, k, Escape) must ignore a key that comes
 * from inside one. Code editors are included on purpose: Monaco types into a `native-edit-context` div that is not an
 * input, a textarea or `contenteditable="true"`, so it is matched by its wrapper and by its textbox role.
 */
export const EDITABLE_SELECTOR =
  'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],.monaco-editor,.native-edit-context'

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as Element | null
  return !!el?.closest?.(EDITABLE_SELECTOR)
}
