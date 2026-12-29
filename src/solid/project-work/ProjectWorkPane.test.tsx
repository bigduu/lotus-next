import { createSignal, flush, Show } from "solid-js"
import { render, type ComponentProps } from "@solidjs/web"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { changeLocale } from "@shared/i18n/runtime"
import { uiText } from "@shared/i18n/text"
import type { ProjectManifest } from "@services/project"
import { ProjectWorkPane } from "./ProjectWorkPane"

type Props = ComponentProps<typeof ProjectWorkPane>
type Loader = NonNullable<Props["loadBoard"]>
type Module = Awaited<ReturnType<Loader>>
type BoardProps = ComponentProps<Module["ProjectWorkBoard"]>
const disposers: Array<() => void> = []
const observed: BoardProps[] = []
const schedule = setTimeout
async function settle(action: () => unknown) {
  await action()
  await new Promise<void>((resolve) => schedule(resolve, 0))
  flush()
}
const project = (id = "A", revision = 1) => ({ id, name: `Project ${id}`, revision,
  resource_revision: 1, status: "active", workspace_bindings: [] }) as unknown as ProjectManifest
const Loaded: Module["ProjectWorkBoard"] = (props) => {
  const [draft, setDraft] = createSignal(`draft-${props.project.id}`)
  observed.push({ project: props.project, ownerAccess: props.ownerAccess, controls: props.controls, onOpenSession: props.onOpenSession })
  return <div data-testid="loaded-board" data-project={props.project.id}>
    <input aria-label="board draft" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
  </div>
}
const pending = () => {
  let resolve!: (module: Module) => void
  const load = vi.fn(() => new Promise<Module>((done) => { resolve = done }))
  return { load, resolve: () => resolve({ ProjectWorkBoard: Loaded }) }
}
function mount(loadBoard: Loader) {
  const host = document.body.appendChild(document.createElement("div"))
  const [current, setCurrent] = createSignal<Partial<Props>>()
  const onClose = vi.fn(() => setCurrent(undefined))
  const dispose = render(() => <><input aria-label="conversation draft" value="conversation" />
    <Show when={current()}>{(value) => <ProjectWorkPane project={project()} docked ownerAccess onClose={onClose}
      loadBoard={loadBoard} {...value()} />}</Show>
  </>, host)
  disposers.push(() => { dispose(); host.remove() })
  return { host, onClose, render: (props: Partial<Props> = {}) => settle(() => setCurrent(props)) }
}
const pane = () => document.querySelector<HTMLElement>("#project-work-pane")!
const closeButton = () => pane().querySelector<HTMLButtonElement>(`button[aria-label="${uiText("project_work_close_board")}"]`)!
beforeEach(async () => {
  await changeLocale("en-US")
  observed.length = 0
})
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose()
  vi.restoreAllMocks()
})

it("shows the pane without loading Board code until project metadata is available", async () => {
  const load = vi.fn<Loader>().mockResolvedValue({ ProjectWorkBoard: Loaded })
  const view = mount(load)
  await view.render({ project: null })
  expect(load).not.toHaveBeenCalled()
  expect(pane().querySelector('[role="status"]')?.textContent).toBe(uiText("project_work_loading"))
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(view.host.querySelector("input")?.value).toBe("conversation")
})

it.each(["close", "Escape"])("keeps %s available during loading and never mounts a late result after close", async (method) => {
  const load = pending(), view = mount(load.load)
  await view.render({ metadataError: "metadata unavailable" })
  expect(pane().textContent).toContain("Project A")
  expect(pane().textContent).toContain("metadata unavailable")
  expect(pane().querySelector('[role="status"]')?.textContent).toBe(uiText("project_work_loading"))
  expect(load.load).toHaveBeenCalledOnce()
  await settle(() => {
    if (method === "close") closeButton().click()
    else pane().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
  })
  expect(view.onClose).toHaveBeenCalledOnce()
  await settle(() => load.resolve())
  expect(pane()).toBeNull()
  expect(observed).toHaveLength(0)
})

it("uses the latest project, controls and access callback when the deferred code arrives", async () => {
  const load = pending(), view = mount(load.load), first = vi.fn(), latest = vi.fn()
  await view.render({ onOpenSession: first })
  const draft = view.host.querySelector("input")!
  draft.value = "keep my conversation"
  const controls = {}
  await view.render({ project: project("B", 4), controls, onOpenSession: latest })
  expect(pane().textContent).toContain("Project B")
  await settle(() => load.resolve())
  expect(load.load).toHaveBeenCalledOnce()
  expect(observed.every((props) => props.project.id === "B")).toBe(true)
  expect(observed.at(-1)).toMatchObject({ project: { id: "B", revision: 4 }, controls, onOpenSession: latest })
  expect(first).not.toHaveBeenCalled()
  expect(latest).not.toHaveBeenCalled()
  expect(view.host.querySelector("input")).toBe(draft)
  expect(draft.value).toBe("keep my conversation")
})

it("retains a loaded Board draft through metadata updates and resets it only for another project or close", async () => {
  const load = vi.fn<Loader>().mockResolvedValue({ ProjectWorkBoard: Loaded }), view = mount(load)
  await view.render()
  const draft = document.querySelector<HTMLInputElement>('[aria-label="board draft"]')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
  await settle(() => { setter.call(draft, "edited planning draft"); draft.dispatchEvent(new Event("input", { bubbles: true })) })
  await view.render({ project: project("A", 2) })
  expect(document.querySelector('[aria-label="board draft"]')).toBe(draft)
  expect(draft.value).toBe("edited planning draft")
  await view.render({ project: project("B") })
  expect(document.querySelector<HTMLInputElement>('[aria-label="board draft"]')?.value).toBe("draft-B")
  await settle(() => closeButton().click())
  await view.render({ project: project("A") })
  expect(document.querySelector<HTMLInputElement>('[aria-label="board draft"]')?.value).toBe("draft-A")
  expect(load).toHaveBeenCalledTimes(2)
})

it("keeps Escape available during a retry and discards the response after closing", async () => {
  const next = pending()
  const load = vi.fn<Loader>().mockRejectedValueOnce(new Error("offline")).mockImplementation(next.load)
  const view = mount(load)
  await view.render()
  const retry = pane().querySelector<HTMLButtonElement>('[role="alert"] button')!
  retry.focus()
  await settle(() => retry.click())
  expect(document.activeElement).toBe(closeButton())
  expect(next.load).toHaveBeenCalledOnce()
  await settle(() => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Escape", bubbles: true, cancelable: true,
  })))
  expect(view.onClose).toHaveBeenCalledOnce()
  await settle(() => next.resolve())
  expect(pane()).toBeNull()
  expect(observed).toHaveLength(0)
})

it("contains a loading failure inside the closeable pane and retries only on explicit request", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  const load = vi.fn<Loader>().mockRejectedValueOnce(new Error("controlled load failure"))
    .mockResolvedValueOnce({ ProjectWorkBoard: Loaded })
  const view = mount(load)
  await view.render()
  expect(pane().querySelector('[role="alert"]')?.textContent).toContain(uiText("work_load_failed"))
  expect(closeButton()).toBeDefined()
  expect(load).toHaveBeenCalledOnce()
  const draft = view.host.querySelector("input")!
  draft.value = "keep after failure"
  await settle(() => [...pane().querySelectorAll("button")].find((button) => button.textContent === uiText("retry_b8784c8d"))!.click())
  expect(load).toHaveBeenCalledTimes(2)
  expect(pane().querySelector('[role="alert"]')).toBeNull()
  expect(pane().querySelector('[data-testid="loaded-board"]')).not.toBeNull()
  expect(view.host.querySelector("input")).toBe(draft)
  expect(draft.value).toBe("keep after failure")
})
