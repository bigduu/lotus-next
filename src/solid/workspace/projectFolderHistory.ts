import { isAbsoluteHostFolder } from "./workspaceFolderSelection"

const limit = 6

// Host workspace suggestions also include unconfirmed paths and are shared
// across clients. Keep confirmed Project choices in this browser profile.
export function projectFolderHistory(backend: string) {
  const key = "lotus.project-folders.v1." + encodeURIComponent(backend)
  function read(): string[] {
    try {
      const paths: unknown = JSON.parse(localStorage.getItem(key) ?? "[]")
      if (!Array.isArray(paths)) return []
      return [...new Set(paths.filter((path): path is string =>
        typeof path === "string" && isAbsoluteHostFolder(path)))].slice(0, limit)
    } catch {
      return []
    }
  }

  function write(paths: string[]) {
    try {
      if (paths.length) localStorage.setItem(key, JSON.stringify(paths))
      else localStorage.removeItem(key)
    } catch {
      // Storage may be disabled. Folder selection must still work.
    }
    return paths
  }

  return {
    read,
    remember(path: string) {
      if (isAbsoluteHostFolder(path)) write([path, ...read().filter((entry) => entry !== path)].slice(0, limit))
    },
    remove(path: string) {
      return write(read().filter((entry) => entry !== path))
    },
  }
}
