type SessionLayout = "workbench" | "environment"

function layoutPrefix(layout: SessionLayout, backend: string) {
  // Use the endpoint without credentials, query parameters, or fragments.
  const url = new URL(backend)
  return `lotus-next.${layout}.v1:${encodeURIComponent(url.origin + url.pathname)}:`
}

export function sessionLayoutStorageKey(layout: SessionLayout, backend: string, sessionId: string | null): string | null {
  if (!sessionId) return null
  return layoutPrefix(layout, backend) + encodeURIComponent(sessionId)
}

export function resetSessionLayouts(backend: string) {
  const prefixes = [layoutPrefix("workbench", backend), layoutPrefix("environment", backend)]
  const storage = window.localStorage
  for (const key of Object.keys(storage)) {
    // A session ID is encoded. A further colon identifies a different record.
    const prefix = prefixes.find(value => key.startsWith(value))
    if (prefix && key.length > prefix.length && !key.includes(":", prefix.length)) storage.removeItem(key)
  }
}
