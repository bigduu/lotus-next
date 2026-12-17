import { getRuntimeConfig } from "@/runtime/runtimeConfig"
import type { BrowserState } from "./types"

type Viewport = { x: number; y: number; width: number; height: number; windowWidth: number; windowHeight: number }
export type SurfaceRequest = { id: string; action: "hide" } | ({ id: string; action: "show" } & Viewport)
export type ManageRequest = { id: string } & (
  | { action: "importCookies" | "addExtension" | "listExtensions" }
  | { action: "removeExtension"; extension: string }
)
export type ManageReport = { message: string; extensions: Array<{ id: string; name: string }> }

function desktopSidecar() {
  const runtime = getRuntimeConfig()
  return runtime.host.kind === "bodhi-desktop" && runtime.endpointSource === "tauri-sidecar"
}

/** Never bind a remote server or an ambiguous profile to a local native surface. */
export function nativeBrowserId(state: BrowserState | null): string | null {
  const id = state?.native_view_id
  const validProfile = (state?.profile_mode === "shared" && state.storage_shared === true) ||
    (state?.profile_mode === "clean" && state.storage_shared === false)
  if (!validProfile || typeof id !== "string" || !id.trim() || !state?.active_tab_id || !desktopSidecar()) return null
  return id
}

async function loadCore() {
  if (!desktopSidecar()) throw new Error("Desktop sidecar required")
  const core = await import("@tauri-apps/api/core")
  if (!core.isTauri()) throw new Error("Native bridge unavailable")
  return core
}

export async function setNativeSurface(request: SurfaceRequest): Promise<boolean> {
  const core = await loadCore()
  return await core.invoke<boolean>("plugin:bodhi-browser|browser_surface", { request }) === true
}

/** File choice, validation and confirmation belong to Bodhi. Never route file contents through Lotus. */
export async function manageNativeBrowser(request: ManageRequest): Promise<ManageReport> {
  const core = await loadCore()
  const result = await core.invoke<ManageReport>("plugin:bodhi-browser|browser_manage", { request })
  if (typeof result?.message !== "string" || !Array.isArray(result.extensions) ||
    !result.extensions.every((entry) => typeof entry?.name === "string" && typeof entry.id === "string")) {
    throw new Error("Invalid browser management response")
  }
  return result
}
