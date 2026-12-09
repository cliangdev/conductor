/** Wiki page paths in a reply (inline code like `engineering/architecture.md`) become markdown links;
 *  MarkdownRenderer's `onWikiLink` then routes them in-app. A pure string rewrite of model output into
 *  markdown the renderer already sanitizes — no raw HTML is ever injected.
 *
 *  Left alone: fenced code blocks, and inline code that is already the text of a markdown link. */
export function linkifyPagePaths(content: string): string {
  // Split out fenced blocks (``` or ~~~, including an unterminated trailing fence) and keep them as-is.
  const parts = content.split(/((?:^|\n)[ \t]*(?:```|~~~)[\s\S]*?(?:\n[ \t]*(?:```|~~~)[^\n]*|$))/g)
  return parts
    .map((part, i) => (i % 2 === 1 ? part : linkifyOutsideFences(part)))
    .join('')
}

function linkifyOutsideFences(text: string): string {
  // Matches an existing [text](url) link (kept verbatim) or a candidate inline-code path.
  return text.replace(
    /\[[^\]]*\]\([^)]*\)|(?<!`)`([A-Za-z0-9_][A-Za-z0-9_./-]*\.md)`(?!`)/g,
    (match, path?: string) => (path ? `[\`${path}\`](/${path})` : match),
  )
}
