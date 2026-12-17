import { beforeEach, expect, it, vi } from "vitest"
import { manageNativeBrowser, nativeBrowserId, setNativeSurface } from "./nativeBrowserBridge"
import type { BrowserState } from "./types"

const sdk = vi.hoisted(() => ({ native: vi.fn(), invoke: vi.fn(), runtime: vi.fn() }))
vi.mock("@tauri-apps/api/core", () => ({ isTauri: sdk.native, invoke: sdk.invoke }))
vi.mock("@/runtime/runtimeConfig", async (original) => ({
  ...await original<typeof import("@/runtime/runtimeConfig")>(), getRuntimeConfig: sdk.runtime,
}))

const active: BrowserState = {
  native_view_id: "a".repeat(32), active_tab_id: "one", profile_mode: "shared", storage_shared: true,
  page_epoch: 1, frame_seq: 0, url: "", title: "", viewport: { width: 640, height: 480 },
  can_go_back: false, can_go_forward: false,
}
beforeEach(() => {
  sdk.native.mockReturnValue(true)
  sdk.runtime.mockReturnValue({ host: { kind: "bodhi-desktop" }, endpointSource: "tauri-sidecar" })
  sdk.invoke.mockReset()
})

it("binds only a consistent local profile with an active tab on the local sidecar", () => {
  expect(nativeBrowserId(active)).toBe(active.native_view_id)
  expect(nativeBrowserId({ ...active, profile_mode: "clean", storage_shared: false })).toBe(active.native_view_id)
  for (const change of [
    { storage_shared: false }, { profile_mode: "clean" as const }, { native_view_id: " " },
    { native_view_id: undefined }, { active_tab_id: null }, { profile_mode: undefined },
  ]) expect(nativeBrowserId({ ...active, ...change })).toBeNull()
  sdk.runtime.mockReturnValue({ host: { kind: "bodhi-desktop" }, endpointSource: "stored-override" })
  expect(nativeBrowserId(active)).toBeNull()
})

it("rejects untrusted hosts and missing native capability before IPC", async () => {
  const request = { action: "importCookies", id: "test" } as const
  sdk.native.mockReturnValue(false)
  await expect(manageNativeBrowser(request)).rejects.toThrow()
  sdk.native.mockReturnValue(true)
  sdk.runtime.mockReturnValue({ host: { kind: "browser" }, endpointSource: "page-origin" })
  await expect(manageNativeBrowser(request)).rejects.toThrow()
  await expect(setNativeSurface({ action: "hide", id: "test" })).rejects.toThrow()
  expect(sdk.invoke).not.toHaveBeenCalled()
})

it("does not repeat a management command on ambiguous or malformed replies", async () => {
  sdk.invoke.mockResolvedValueOnce({ message: "", extensions: [{}] })
  const request = { action: "removeExtension", id: "test", extension: "selected" } as const
  await expect(manageNativeBrowser(request)).rejects.toThrow()
  expect(sdk.invoke).toHaveBeenCalledExactlyOnceWith("plugin:bodhi-browser|browser_manage", { request })
})
