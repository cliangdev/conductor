/**
 * The height of the pane a document scrolls inside, shared by the markdown and HTML viewers so the two
 * cannot drift. Below md the pane stops above a pinned bottom bar (`--review-bar-h`, see lib/pinnedBars).
 */
export function docPaneClasses(fullView: boolean): string {
  return fullView
    ? 'min-h-[28rem] h-[calc(100dvh-9rem)]'
    : 'min-h-[28rem] h-[calc(70dvh-var(--review-bar-h,0px))] md:h-[70dvh] lg:h-[calc(100dvh-17rem)]'
}
