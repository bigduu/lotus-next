type SessionLayout = "workbench" | "environment"

export function sessionLayoutStorageKey(layout: SessionLayout, backend: string, sessionId: string | null): string | null {
  if (!sessionId) return null
  // Use the endpoint without credentials, query parameters, or fragments.
  const url = new URL(backend)
  return `lotus-next.${layout}.v1:${encodeURIComponent(url.origin + url.pathname)}:${encodeURIComponent(sessionId)}`
}
