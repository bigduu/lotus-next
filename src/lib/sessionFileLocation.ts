export type SubagentFileChangeSource = {
  sessionId: string
  title: string
  workspace?: string
  separateFileLocation: boolean
}

export const canonicalizeFileChangePath = (filePath: string): string =>
  filePath
    .replace(/\\/g, "/")
    .replace(/^\/private\/tmp(?=\/|$)/, "/tmp")
    .replace(/^\/private\/var(?=\/|$)/, "/var")

const isAbsoluteFileChangePath = (filePath: string): boolean =>
  filePath.startsWith("/") || /^[a-zA-Z]:\//.test(filePath)

function normalizeFileChangePath(
  filePath: string,
  payloadWorkspace?: string,
  sessionWorkspace?: string,
): string {
  const normalizedPath = canonicalizeFileChangePath(filePath)
  if (isAbsoluteFileChangePath(normalizedPath)) return normalizedPath

  const workspace = canonicalizeFileChangePath(payloadWorkspace || sessionWorkspace || "").replace(
    /\/$/,
    "",
  )
  return workspace ? `${workspace}/${normalizedPath.replace(/^\.\//, "")}` : normalizedPath
}

/** Resolve the same file identity for a chat preview and its Review destination. */
export function sessionFileLocation(
  payload: { file_path: string; workspace?: string },
  sessionWorkspace?: string,
  source?: SubagentFileChangeSource,
) {
  const filePath = normalizeFileChangePath(
    payload.file_path,
    payload.workspace,
    source ? source.workspace : sessionWorkspace,
  )
  // A remote environment or an unresolved relative path has its own file
  // identity even if the displayed path appears elsewhere in this tree.
  const id = source && (source.separateFileLocation || !isAbsoluteFileChangePath(filePath))
    ? `subagent-file:${JSON.stringify([source.sessionId, filePath])}`
    : `file:${filePath}`
  return { id, filePath }
}
