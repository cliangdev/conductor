/**
 * The height of the pane a document scrolls inside, shared by the markdown and HTML viewers so the two
 * cannot drift. The pane stops above the pinned review bar (`--review-bar-h`, see lib/pinnedBars): below
 * md for the inline pane, always in full view, where the bar sits inside the overlay under the pane.
 * The minimum never exceeds the viewport, so a short landscape phone still leaves page to swipe on.
 */
export function docPaneClasses(fullView: boolean): string {
  return fullView
    ? 'min-h-[min(28rem,60dvh)] h-[calc(100dvh-9rem-var(--review-bar-h,0px))]'
    : 'min-h-[min(28rem,60dvh)] h-[calc(70dvh-var(--review-bar-h,0px))] md:h-[70dvh] lg:h-[calc(100dvh-17rem)]'
}
