import { render, type JSX } from "@solidjs/web"
import { createSignal, flush, type Accessor } from "solid-js"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { sessionLayoutStorageKey } from "@/lib/sessionLayoutStorage"
import { EnvironmentCard, EnvironmentLauncher } from "./Environment"
import { createEnvironment, type EnvironmentController } from "./createEnvironment"

vi.mock("@lucide/solid", () => ({ ChevronRight: () => null, File: () => null, FileDiff: () => null, FolderGit2: () => null,
  FolderKanban: () => null, Image: () => null, ListFilter: () => null, Monitor: () => null }))

const cleanups: Array<() => void> = []
beforeEach(() => localStorage.clear())
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })
function mount(content: (environment: EnvironmentController) => JSX.Element, backend?: Accessor<string>, width = 1090) {
  const host = document.body.appendChild(document.createElement("div"))
  host.getBoundingClientRect = () => new DOMRect(0, 0, width, 800)
  let environment!: EnvironmentController
  const dispose = render(() => {
    environment = createEnvironment({ sessionId: () => "session", pageVisible: () => true, sidePaneOpen: () => false }, backend)
    return content(environment)
  }, host)
  environment.bindLayout(host)
  flush()
  environment.toggle()
  flush()
  cleanups.push(() => { dispose(); host.remove() })
  return host
}

it("exposes Environment independently from the side pane", () => {
  const host = mount((environment) => <EnvironmentLauncher environment={environment} labeled />)
  const launcher = host.querySelector<HTMLButtonElement>("button")!

  expect(launcher.textContent).toBe("环境")
  expect(launcher.getAttribute("aria-label")).toBe("收起环境")
  expect(launcher.getAttribute("aria-expanded")).toBe("true")
  expect(launcher.getAttribute("aria-controls")).toBeTruthy()
  launcher.click()
  flush()
  expect(launcher.getAttribute("aria-expanded")).toBe("false")
  expect(launcher.getAttribute("aria-label")).toBe("打开环境")
})

it("renders truthful Environment details without a popup portal", () => {
  const openReview = vi.fn()
  const previewImage = vi.fn()
  const previewUrl = "data:image/png;base64,cHJldmlldw=="

  const host = mount((environment) => (
      <div data-layout-slot>
        <EnvironmentCard
          environment={environment}
          workspace="/workspace/zenith"
          projectName="Zenith"
          placement={{ kind: "local", host: "Mac" }}
          changes={{ fileCount: 2, editCount: 2, addedLines: 3, removedLines: 1 }}
          sources={[
            {
              id: "image:1",
              name: "reference.png",
              kind: "image",
              previewUrl,
            },
          ]}
          onOpenReview={openReview}
          onPreviewImage={previewImage}
        />
      </div>
  ))

  const card = host.querySelector<HTMLElement>("[data-environment-card]")
  expect(card?.closest("[data-layout-slot]")).toBe(host.firstElementChild)
  expect(card?.getAttribute("aria-label")).toBe("环境")
  expect(card?.textContent).toContain("环境")
  const text = card?.textContent ?? ""
  expect(text).toContain("Zenith项目")
  expect(text.indexOf("项目")).toBeLessThan(text.indexOf("来源"))
  expect(card?.textContent).toContain("文件变更")
  expect(card?.textContent).toContain("本机")
  expect(card?.textContent).toContain("zenith")
  expect(card?.textContent).toContain("Zenith")
  expect(card?.textContent).toContain("reference.png")
  expect(card?.textContent).not.toContain("Create pull request")

  const changes = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent?.includes("文件变更"),
  )
  changes?.click()
  expect(openReview).toHaveBeenCalledTimes(1)

  const sourcePreview = host.querySelector<HTMLButtonElement>(
    'button[aria-label="预览 reference.png"]',
  )
  expect(sourcePreview?.querySelector("img")?.getAttribute("src")).toBe(previewUrl)
  sourcePreview?.click()
  expect(previewImage).toHaveBeenCalledExactlyOnceWith(previewUrl)
  expect(document.querySelectorAll("[data-environment-card]")).toHaveLength(1)
})

it("keeps workspace paths separate from an unreported execution location", () => {
  const host = mount((environment) => <EnvironmentCard environment={environment} workspace="/Users/example/project"
    changes={{ fileCount: 0, editCount: 0, addedLines: 0, removedLines: 0 }} sources={[]}
    onOpenReview={vi.fn()} onPreviewImage={vi.fn()} />)
  expect(host.textContent).toContain("/Users/example/project")
  expect(host.textContent).toContain("运行位置未确认")
  expect(host.textContent).not.toContain("本机")
})

it("restores the same session's manual layout only on the matching Host", () => {
  const firstHost = "https://first.example/api/v1"
  const [backend, setBackend] = createSignal(firstHost)
  let environment!: EnvironmentController
  const host = mount((controller) => {
    environment = controller
    return <EnvironmentLauncher environment={environment} />
  }, backend)
  const launcher = host.querySelector<HTMLButtonElement>("button")!

  expect(launcher.getAttribute("aria-expanded")).toBe("true")
  expect(environment.requestsHistory()).toBe(true)

  setBackend("https://second.example/api/v1")
  flush()
  expect(launcher.getAttribute("aria-expanded")).toBe("false")
  expect(environment.preference()).toBe("auto")
  expect(environment.requestsHistory()).toBe(false)

  setBackend(firstHost)
  flush()
  expect(launcher.getAttribute("aria-expanded")).toBe("true")
  expect(environment.preference()).toBe("open")
  expect(environment.requestsHistory()).toBe(false)
})

it("keeps overlay toggles local to this visit even with a saved side panel", () => {
  const backend = "https://first.example/api/v1"
  const key = sessionLayoutStorageKey("environment", backend, "session")!
  localStorage.setItem(key, "open")
  let environment!: EnvironmentController
  mount((controller) => {
    environment = controller
    return <EnvironmentLauncher environment={controller} />
  }, () => backend, 531)
  expect(environment.visible()).toBe(true)
  expect(environment.reservedWidth()).toBe(0)
  environment.toggle()
  flush()
  expect(environment.visible()).toBe(false)
  expect(localStorage.getItem(key)).toBe("open")
})

it("returns a manually open panel to auto without continuing its earlier-history request", () => {
  const firstHost = "https://first.example/api/v1"
  const [backend, setBackend] = createSignal(firstHost)
  const current = sessionLayoutStorageKey("environment", firstHost, "session")!
  const other = sessionLayoutStorageKey("environment", firstHost, "other")!
  const workbench = sessionLayoutStorageKey("workbench", firstHost, "session")!
  const secondHost = "https://second.example/api/v1"
  const foreign = sessionLayoutStorageKey("environment", secondHost, "session")!
  localStorage.setItem(other, "closed")
  localStorage.setItem(workbench, '{"version":2,"state":{"dockWidth":400}}')
  localStorage.setItem(foreign, "open")
  let environment!: EnvironmentController
  mount((controller) => {
    environment = controller
    return <EnvironmentLauncher environment={environment} />
  }, backend)
  expect(localStorage.getItem(current)).toBe("open")
  expect(environment.visible()).toBe(true)
  expect(environment.requestsHistory()).toBe(true)

  environment.dismiss()
  flush()
  expect(environment.visible()).toBe(false)
  expect(localStorage.getItem(current)).toBe("open")
  environment.toggle()
  flush()
  expect(environment.visible()).toBe(true)

  environment.restoreAutomaticLayout()
  flush()
  expect(environment.preference()).toBe("auto")
  expect(environment.visible()).toBe(false)
  expect(environment.requestsHistory()).toBe(false)
  expect(localStorage.getItem(current)).toBeNull()
  expect(localStorage.getItem(other)).toBe("closed")
  expect(localStorage.getItem(workbench)).toBe('{"version":2,"state":{"dockWidth":400}}')
  setBackend(secondHost)
  flush()
  expect(environment.preference()).toBe("open")
  expect(localStorage.getItem(foreign)).toBe("open")
  setBackend(firstHost)
  flush()
  expect(environment.preference()).toBe("auto")
  expect(environment.requestsHistory()).toBe(false)
})
