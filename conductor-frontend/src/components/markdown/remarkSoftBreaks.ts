interface MdNode {
  type: string
  value?: string
  children?: MdNode[]
}

/** Remark plugin: a single line break inside a paragraph starts a new line, instead of reading as a space. */
export function remarkSoftBreaks() {
  return (tree: MdNode): void => split(tree)
}

function split(node: MdNode): void {
  if (!node.children) return
  node.children = node.children.flatMap((child) => {
    if (child.type !== 'text' || !child.value?.includes('\n')) {
      split(child)
      return [child]
    }
    return child.value.split(/[ \t]*\r?\n/).flatMap((value, i): MdNode[] => [
      ...(i > 0 ? [{ type: 'break' }] : []),
      ...(value ? [{ type: 'text', value }] : []),
    ])
  })
}
