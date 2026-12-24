import { apiClient, isApiError } from "@services/api"

import { officePreview, type OfficePage } from "./officePreview"
import { legacyOffice } from "./legacyOffice"
import { wordPreview } from "./wordPreview"

export interface PreviewRequest {
  session: string
  birth?: string
  workspace?: string
  project?: string | null
  path: string
  supported: boolean
}

export type FileContent =
  | { kind: "text" | "word"; text: string }
  | { kind: "image" | "video" | "audio"; blob: Blob }
  | { kind: "office"; pages: OfficePage[] }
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
    return await decodePreview(response)
  } catch (error) {
    const status = isApiError(error) ? error.status : 0
    return { kind: "error", reason: status === 404 ? "preview_missing" : status === 401 || status === 403 ? "preview_denied"
      : status === 413 ? "preview_large" : status === 415 ? "preview_unsupported" : status === 409 ? "preview_stale" : "preview_unavailable" }
  }
}

export async function decodePreview(response: Response): Promise<FileContent> {
  const mime = response.headers.get("content-type")?.split(";")[0]?.trim()
  if (mime === "text/plain") return { kind: "text", text: await response.text() }
  if (mime === "application/pdf") return { kind: "pdf", bytes: new Uint8Array(await response.arrayBuffer()) }
  if (mime && /^image\/(?:png|jpeg|gif|webp|bmp|avif|x-icon)$/.test(mime)) return { kind: "image", blob: await response.blob() }
  if (mime && /^video\/(?:mp4|quicktime|webm|ogg)$/.test(mime)) return { kind: "video", blob: await response.blob() }
  if (mime && /^audio\/(?:mpeg|wav|ogg|mp4|flac)$/.test(mime)) return { kind: "audio", blob: await response.blob() }
  if (mime && ["application/vnd.lotus.office+json", "application/msword", "application/vnd.ms-powerpoint", "application/vnd.ms-excel"].includes(mime)) {
    try {
      const pages = mime === "application/vnd.lotus.office+json" ? officePreview(await response.json())
        : legacyOffice(new Uint8Array(await response.arrayBuffer()), mime)
      if (pages.some(page => page.rows.length)) return { kind: "office", pages }
    } catch {
      // Malformed or encrypted documents do not have a text fallback.
    }
    return { kind: "error", reason: "preview_unsupported" }
  }
  if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml") {
    const data = await response.arrayBuffer()
    if (data.byteLength > 2 * 1024 * 1024) return { kind: "error", reason: "preview_large" }
    const text = wordPreview(new TextDecoder().decode(data))
    return text ? { kind: "word", text } : { kind: "error", reason: "preview_unsupported" }
  }
  await response.body?.cancel()
  return { kind: "error", reason: "preview_unsupported" }
}
