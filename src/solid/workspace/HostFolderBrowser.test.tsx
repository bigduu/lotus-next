import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { expect, it, vi } from "vitest"
import { workspaceService } from "@services/workspace"
import { HostFolderBrowseButton } from "./HostFolderBrowseButton"
import { isAbsoluteHostFolder } from "./workspaceFolderSelection"

vi.mock("@kobalte/core/popover", async () => {
  const { createRequire } = await vi.importActual<{
    createRequire: (url: string) => { resolve: (specifier: string) => string }
  }>("node:module")
  const entry = createRequire(import.meta.url).resolve("@kobalte/core/popover")
  return vi.importActual(entry.replace(/\.jsx$/, ".js"))
})
vi.mock("@lucide/solid", () => ({ Folder: () => null }))
vi.mock("@services/api", () => ({ getBackendHost: () => "fixture", isApiError: () => false }))
vi.mock("@services/workspace", () => ({ workspaceService: { browseFolder: vi.fn() } }))

it("takes a fresh initial path on each open and cancels the prior visit on close", async () => {
  const browse = vi.mocked(workspaceService.browseFolder)
  browse.mockImplementation(() => new Promise(() => {}))
  const host = document.body.appendChild(document.createElement("div"))
  const [path, setPath] = createSignal("")
  const dispose = render(() => <HostFolderBrowseButton label="Browse" selectLabel="Choose" scope="workspace"
    initialPath={isAbsoluteHostFolder(path().trim()) ? path().trim() : undefined}
    validate={vi.fn()} onSelect={vi.fn()} />, host)
  const toggle = async () => {
    host.querySelector("button")!.click()
    flush()
    await Promise.resolve()
    flush()
  }
  try {
    flush()
    expect(browse).not.toHaveBeenCalled()
    await toggle()
    await vi.waitFor(() => {
      flush()
      expect(browse).toHaveBeenCalledWith(undefined, expect.any(AbortSignal), "workspace")
    })
    setPath(" /work/new ")
    flush()
    expect(browse).toHaveBeenCalledTimes(1)
    await toggle()
    expect(browse.mock.calls[0]![1]?.aborted).toBe(true)
    await toggle()
    await vi.waitFor(() => {
      flush()
      expect(browse).toHaveBeenCalledTimes(2)
    })
    expect(browse).toHaveBeenLastCalledWith("/work/new", expect.any(AbortSignal), "workspace")
  } finally {
    dispose()
    host.remove()
  }
})
