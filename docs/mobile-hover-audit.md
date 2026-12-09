# Mobile hover-only audit (COND-61)

Hover-revealed controls in `conductor-frontend/src`. Pattern for fixes: `md:opacity-0 md:group-hover:opacity-100` plus `focus-visible`/`focus-within` reveal, and a 44px target below md (`max-md:min-h-11 max-md:min-w-11`, or a `max-md:before:-inset-3` hit area for small icon buttons).

| # | File:line | Control | Owner | Status |
|---|-----------|---------|-------|--------|
| 1 | components/ui/RowActionsMenu.tsx:45 | kebab trigger | T1.7 | always visible; 44px below md |
| 2 | components/ui/copyable-id.tsx:34,51 | copy icon (opacity-40, not hidden) | T1.7 | 44px below md |
| 3 | components/markdown/MermaidDiagram.tsx:69,92 | copy/expand + zoom controls | T1.7 | visible below md; 44px buttons |
| 4 | components/workitems/WorkItemBoardView.tsx:125 | select checkbox | T1.7 | max-md visible; 44px hit area |
| 5 | components/workitems/WorkItemGridView.tsx:83 | select checkbox | T1.7 | max-md visible; 44px hit area |
| 6 | components/workitems/MediaUploadPanel.tsx:442 | remove-asset X | T1.7 | visible below md; 44px hit area |
| 7 | components/api-keys/ApiKeySection.tsx:26 | Copy button | T1.7 | visible below md; 44px |
| 8 | app/app/projects/[projectId]/settings/cli/page.tsx:80 | Copy button | T1.7 | visible below md; 44px |
| 9 | components/marketing/compose/ComposePostPage.tsx:349,368 | remove-media X (2) | T1.7 | visible below md; 44px hit area |
| 10 | components/marketing/creatives/RendersPanel.tsx:408 | expand hint icon (decorative) | T1.7 | visible below md |
| 11 | components/layout/Sidebar.tsx:155 | workspace chevron (opacity-50) | T1.3 | done |
| 12 | components/comments/CommentableDocument | hover affordances | T2.2 | pending |
| 13 | components/marketing/media/MediaChooser.tsx:279 | remove/select X | T3.4 | done (T3.4) |
| 14 | components/marketing/media/MediaLibrary.tsx:350 | select checkbox | T3.4 | done (T3.4) |
| 15 | components/marketing/creatives/CreativeLibraryGrid.tsx:556 | select checkbox | T3.4 | done (T3.4) |
| 16 | components/marketing/creatives/CreativeEditor.tsx:485 | frame action button | T4.1 | pending |

No `invisible group-hover`, `hidden group-hover`, `group-hover:flex` or `group-hover:block` patterns exist in `src/`.
