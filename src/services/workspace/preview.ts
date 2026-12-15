import { apiClient, isApiError } from "@services/api"

export interface PreviewRequest {
  session: string
  birth?: string
  workspace?: string
  project?: string | null
  path: string
  supported: boolean
}

export type FileContent =
  | { kind: "text"; text: string }
  | { kind: "image"; blob: Blob }
  | { kind: "pdf"; bytes: Uint8Array }
  | { kind: "error"; reason: "preview_denied" | "preview_missing" | "preview_large" | "preview_unsupported" | "preview_unavailable" | "preview_stale" }

export async function previewFile(request: PreviewRequest, signal: AbortSignal): Promise<FileContent> {
  if (!request.supported || !request.birth || !request.workspace) return { kind: "error", reason: "preview_unavailable" }
  try {
    const response = await apiClient.fetchRaw("sessions/" + encodeURIComponent(request.session) + "/file-preview", {
      method: "POST", cache: "no-store", redirect: "error", signal,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        expected_created_at: request.birth, expected_workspace: request.workspace,
        expected_project_id: request.project ?? null, path: request.path,
      }),
    })
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim()
    if (mime === "text/plain") return { kind: "text", text: await response.text() }
    if (mime === "application/pdf") return { kind: "pdf", bytes: new Uint8Array(await response.arrayBuffer()) }
    if (mime && /^image\/(?:png|jpeg|gif|webp)$/.test(mime)) return { kind: "image", blob: await response.blob() }
    await response.body?.cancel()
    return { kind: "error", reason: "preview_unsupported" }
  } catch (error) {
    const status = isApiError(error) ? error.status : 0
    return { kind: "error", reason: status === 404 ? "preview_missing" : status === 401 || status === 403 ? "preview_denied"
      : status === 413 ? "preview_large" : status === 415 ? "preview_unsupported" : status === 409 ? "preview_stale" : "preview_unavailable" }
  }
}
