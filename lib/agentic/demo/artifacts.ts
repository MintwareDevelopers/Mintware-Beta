type AstNode = { name?: string; id?: number; nodes?: AstNode[] }

/** Called only after the reader's forge build --ast --force completed.
 * Missing compiler metadata must never turn into an opaque property-access error.
 */
export function immutableNodes(
  artifact: { ast?: { nodes?: AstNode[] } },
  contractName: string
): AstNode[] {
  const nodes = artifact.ast?.nodes?.find((node) => node.name === contractName)?.nodes
  if (!Array.isArray(nodes)) {
    throw Error(
      `Missing compiler AST for ${contractName}; rebuild the required engine sources with forge build --ast --force.`
    )
  }
  return nodes
}
export function immutableId(nodes: AstNode[], name: string): number {
  const id = nodes.find((node) => node.name === name)?.id
  if (!Number.isInteger(id)) throw Error(`Compiler AST has no immutable declaration for ${name}`)
  return id!
}
