export interface Reference {
  path: string
  local?: boolean
}

export function validPath(path: string) {
  return Boolean(path && !/[\r\n]/.test(path) && !path.includes("\0"))
}

export function uniqueFiles(files: Reference[]) {
  const seen = new Set<string>()
  return files.filter(({ path }) => {
    if (!validPath(path) || seen.has(path)) return false
    seen.add(path)
    return true
  })
}

// Keep native selections in memory only, in the composer that received them.
export function recentReferences() {
  const history = new Map<string, Reference[]>()
  return {
    read: (scope: string) => history.get(scope) ?? [],
    remember(scope: string, files: Reference[]) {
      const items = uniqueFiles([...files, ...(history.get(scope) ?? [])]).slice(0, 12)
      history.delete(scope)
      history.set(scope, items)
      if (history.size > 20) history.delete(history.keys().next().value!)
    },
  }
}

export function containsFilePath(value: string) {
  return /[a-z]:[\\/][^/\s]|\\\\[^\\\s]+\\|(?:^|[\s@"'（(“：])~?\/[^/\s]+[/.][^\s]|\.zip\b/i.test(value)
}
