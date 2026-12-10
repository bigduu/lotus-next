import { createContext, createSignal, flush, onSettled, Show, useContext } from "solid-js"
import { render as renderSolid, type JSX } from "@solidjs/web"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { uiText } from "@shared/i18n/text"
import { ApiError } from "@services/api/errors"
import type { WorkflowCatalogEntry } from "@services/command/workflowCatalog"
import type { WorkflowRunSnapshot } from "@services/workflow/workflowRuns"
import { WorkflowRunsDialog, type WorkflowRunsContentLoader } from "./WorkflowRunsDialog"
import RunSession from "./WorkflowRunsContent"

vi.mock("@lucide/solid", () => {
  const Icon = () => <svg aria-hidden="true" />
  return { ArrowLeft: Icon, Check: Icon, ChevronDown: Icon, Plus: Icon, RefreshCw: Icon, Search: Icon, X: Icon }
})

// Chromium covers the real responsive portal/Escape path. Exercise the
// dialog's own focus callback and native lazy content behind a JSDOM boundary.
vi.mock("../../ui/responsive-dialog", () => {
  const ChangeOpen = createContext<(open: boolean) => void>()
  type Children = { children: JSX.Element }
  return {
    ResponsiveDialog: (props: Children & { open: boolean; onOpenChange: (open: boolean) => void }) =>
      <Show when={props.open}><ChangeOpen value={props.onOpenChange}>{props.children}</ChangeOpen></Show>,
    ResponsiveDialogContent: (props: Children & {
      ref: (element: HTMLDivElement) => void; onOpenAutoFocus: (event: Event) => void;
    }) => {
      const change = useContext(ChangeOpen)
      onSettled(() => { props.onOpenAutoFocus(new Event("focus", { cancelable: true })) })
      return <div role="dialog" ref={props.ref} tabindex={-1} onKeyDown={(event) => {
        if (event.key === "Escape") change(false)
      }}>
        <button type="button" aria-label={uiText("close_3fd47edc")} data-slot="responsive-dialog-close" onClick={() => change(false)} />
        {props.children}
      </div>
    },
    ResponsiveDialogTitle: (props: Children) => <h2>{props.children}</h2>,
    ResponsiveDialogDescription: (props: Children) => <p>{props.children}</p>,
  }
})

const mocks = vi.hoisted(() => ({ catalog: vi.fn(), list: vi.fn(), detail: vi.fn(), events: vi.fn(), start: vi.fn(), cancel: vi.fn() }))
vi.mock("@services/command/workflowCatalog", async (original) => ({
  ...await original<typeof import("@services/command/workflowCatalog")>(), getWorkflowCatalog: mocks.catalog,
}))
vi.mock("@services/workflow/workflowRuns", async (original) => ({
  ...await original<typeof import("@services/workflow/workflowRuns")>(),
  workflowRuns: { list: mocks.list, detail: mocks.detail, events: mocks.events, start: mocks.start, cancel: mocks.cancel },
}))

const entry: WorkflowCatalogEntry = { id: "review", name: "Read selected files", description: "Read only", kind: "orchestration",
  source: "user", revision: 7, status: "valid", winner: true, invocation_policy: { explicit: true },
  argument_schema: { type: "object", properties: { file: { type: "string" } }, required: ["file"], additionalProperties: false } }
function snapshot(sessionId = "primary", status: WorkflowRunSnapshot["status"] = "running", sequence = 5): WorkflowRunSnapshot {
  return { run_id: `${sessionId}-run`, session_id: sessionId, workflow_id: "review", workflow_revision: 7, status, can_cancel: true,
    last_sequence: sequence, steps: [{ id: "selected", status: "succeeded", attempts: 1 }, { id: "other", status: "skipped", attempts: 0 }],
    budget: { max_steps: 8, max_retries: 2, max_agents: 1, wall_time_ms: 30000, max_tokens: 1000, max_cost_micros: null },
    usage: { steps: 1, retries: 0, agents: 0, tokens: 20, cost_micros: null }, child_agent_count: 0,
    created_at: "2026-10-08T00:00:00Z", updated_at: "2026-10-08T00:00:01Z" }
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const disposers = new Set<() => void>()
const schedule = setTimeout
async function settle(action: () => unknown = () => undefined) {
  await action()
  await new Promise<void>((resolve) => schedule(resolve, 0))
  flush()
}
beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset())
  mocks.catalog.mockResolvedValue({ revision: 1, entries: [entry, { ...entry, id: "instruction", kind: "instruction", name: "Chat instruction" }] })
  mocks.list.mockResolvedValue([])
  mocks.detail.mockImplementation(async (sessionId: string) => snapshot(sessionId))
  mocks.events.mockResolvedValue([])
})
afterEach(() => {
  for (const dispose of disposers) dispose()
  vi.useRealTimers()
})
async function mount(sessionId = "primary", loadContent?: WorkflowRunsContentLoader) {
  const host = document.body.appendChild(document.createElement("div"))
  const [session, setSession] = createSignal(sessionId)
  const close = vi.fn()
  const dispose = renderSolid(() => <WorkflowRunsDialog sessionId={session()} sessionTitle={`${session()} chat`}
    onClose={close} loadContent={loadContent} />, host)
  const unmount = () => { disposers.delete(unmount); dispose(); host.remove(); flush() }
  disposers.add(unmount)
  await settle()
  return { unmount, close, render: (id: string) => settle(() => setSession(id)) }
}
const body = () => document.querySelector('[role="dialog"]')!
function button(label: string) {
  const found = [...body().querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label || item.getAttribute("aria-label") === label)
  if (!found) throw new Error(`Missing button: ${label}`)
  return found
}
async function click(element: HTMLElement) { await settle(() => element.click()) }
async function choose(revision = 7, source: WorkflowCatalogEntry["source"] = "user") {
  await click(button("选择编排"))
  const detail = `${uiText(`workflow_picker_source_${source}`)} · r${revision}`
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((item) => item.getAttribute("aria-disabled") !== "true" && item.textContent?.includes(detail))
  if (!option) throw new Error(`Missing enabled workflow: ${detail}`)
  await click(option)
}
async function args(value: string) {
  const field = body().querySelector<HTMLTextAreaElement>("textarea")!
  await settle(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value)
    field.dispatchEvent(new Event("input", { bubbles: true }))
  })
}

describe("Workflow Run loading boundary", () => {
  it("receives Escape on the panel when initial focus on Close has not landed", async () => {
    const opener = document.body.appendChild(document.createElement("button"))
    opener.focus()
    const focus = HTMLElement.prototype.focus
    const delayedClose = vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement, options) {
      if (!this.matches('[data-slot="responsive-dialog-close"]')) focus.call(this, options)
    })
    try {
      const { close, unmount } = await mount()
      expect(document.activeElement).toBe(body())
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      expect(close).toHaveBeenCalledOnce()
      unmount()
      await vi.waitFor(() => expect(document.activeElement).toBe(opener))
    } finally {
      delayedClose.mockRestore()
      opener.remove()
    }
  })

  it("shows the focused, dismissable shell during loading and never mounts content after close", async () => {
    const pending = deferred<Awaited<ReturnType<WorkflowRunsContentLoader>>>()
    const loadContent = vi.fn(() => pending.promise)
    const { unmount, close } = await mount("primary", loadContent)
    expect(loadContent).toHaveBeenCalledTimes(1)
    expect(body().textContent).toContain("primary chat")
    expect(body().querySelector('[role="status"]')?.textContent).toBe(uiText("workflow_run_loading"))
    expect(mocks.catalog).not.toHaveBeenCalled()
    expect(mocks.list).not.toHaveBeenCalled()
    const dismiss = button(uiText("close_3fd47edc"))
    expect(document.activeElement).toBe(dismiss)
    await settle(() => dismiss.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
    expect(close).toHaveBeenCalledTimes(1)
    await click(dismiss)
    expect(close).toHaveBeenCalledTimes(2)
    unmount()
    await settle(() => pending.resolve({ default: RunSession }))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(mocks.catalog).not.toHaveBeenCalled()
    expect(mocks.list).not.toHaveBeenCalled()
  })

  it("loads only the current session when the pane changes before the chunk resolves", async () => {
    const pending = deferred<Awaited<ReturnType<WorkflowRunsContentLoader>>>()
    const loadContent = vi.fn(() => pending.promise)
    mocks.list.mockImplementation(async (id: string) => [snapshot(id)])
    const { render } = await mount("primary", loadContent)
    const shell = body()
    await render("side")
    expect(body()).toBe(shell)
    expect(body().textContent).toContain("side chat")
    expect(mocks.catalog).not.toHaveBeenCalled()
    await settle(() => pending.resolve({ default: RunSession }))
    expect(loadContent).toHaveBeenCalledTimes(1)
    expect(mocks.catalog).toHaveBeenCalledExactlyOnceWith("side", expect.any(AbortSignal))
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith("side", expect.any(AbortSignal))
    expect(body().textContent).toContain("side-run")
    expect(body().textContent).not.toContain("primary-run")
  })

  it("contains a failed chunk in a private alert while close and Escape remain available", async () => {
    const pending = deferred<Awaited<ReturnType<WorkflowRunsContentLoader>>>()
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const { close } = await mount("primary", () => pending.promise)
    const shell = body()
    const dismiss = button(uiText("close_3fd47edc"))
    await settle(() => pending.reject(new Error("PRIVATE_CHUNK_URL")))
    expect(body()).toBe(shell)
    expect(body().querySelector('[role="alert"]')?.textContent).toContain(uiText("this_section_could_not_render_try_again_or_reload_the_p_e644d5da"))
    expect(body().textContent).not.toContain("PRIVATE_CHUNK_URL")
    expect(document.activeElement).toBe(dismiss)
    expect(mocks.list).not.toHaveBeenCalled()
    await settle(() => dismiss.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })))
    expect(close).toHaveBeenCalledTimes(1)
    await click(dismiss)
    expect(close).toHaveBeenCalledTimes(2)
  })
})

describe("Workflow Run dialog", () => {
  it("admits only orchestration, validates args and fences duplicate start intent", async () => {
    const pending = deferred<WorkflowRunSnapshot>(); mocks.start.mockReturnValue(pending.promise)
    await mount(); expect(body().textContent).not.toContain("Chat instruction")
    await choose(); expect(button("启动运行").disabled).toBe(true)
    await args('{"file":"docs/one.md"}')
    const start = button("启动运行")
    await settle(() => { start.click(); start.click() })
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith("primary", { entry, argsText: '{"file":"docs/one.md"}' })
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.disabled).toBe(true)
    expect(button("选择编排").disabled).toBe(true)
    mocks.list.mockResolvedValue([snapshot()])
    await settle(() => pending.resolve(snapshot()))
    expect(body().textContent).toContain("运行中")
    expect(body().textContent).toContain("已跳过")
    expect(body().textContent).toContain("金额用量：未计量")
  })
  it("keeps a removed revision's arguments and requires an available revision before starting", async () => {
    mocks.start.mockRejectedValue(new ApiError("PRIVATE_PATH_TOKEN", 400, "Bad"))
    await mount(); await choose(); await args('{"file":"keep/me.md"}')
    const updatedEntry = { ...entry, revision: 8 }
    mocks.catalog.mockResolvedValue({ revision: 2, entries: [updatedEntry] })
    await click(button("刷新"))
    expect(button("选择编排").textContent).toContain("用户 · r7")
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe('{"file":"keep/me.md"}')
    expect(button("启动运行").disabled).toBe(true)
    expect(body().textContent).toContain(uiText("workflow_run_revision_unavailable"))
    expect(mocks.start).not.toHaveBeenCalled()
    await choose(8); expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("{}")
    await args('{"file":"new.md"}')
    await click(button("启动运行"))
    expect(mocks.start).toHaveBeenCalledExactlyOnceWith("primary", { entry: updatedEntry, argsText: '{"file":"new.md"}' })
    expect(body().textContent).toContain("已保留选择")
    expect(body().textContent).not.toContain("PRIVATE_PATH_TOKEN")
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe('{"file":"new.md"}')
  })
  it("keeps separate argument drafts when the active source changes at the same revision", async () => {
    const projectEntry: WorkflowCatalogEntry = { ...entry, source: "project" }
    const { render } = await mount()
    await choose(); await args('{"file":"user.md"}')
    mocks.catalog.mockResolvedValue({ revision: 2, entries: [{ ...entry, winner: false }, projectEntry] })
    await click(button("刷新"))
    expect(button("启动运行").disabled).toBe(true)
    await choose(7, "project")
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("{}")
    await args('{"file":"project.md"}')

    mocks.catalog.mockResolvedValue({ revision: 3, entries: [entry, { ...projectEntry, winner: false }] })
    await click(button("刷新"))
    expect(button("启动运行").disabled).toBe(true)
    await choose()
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe('{"file":"user.md"}')
    expect(button("启动运行").disabled).toBe(false)

    await render("other")
    await choose()
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("{}")
    expect(mocks.start).not.toHaveBeenCalled()
  })
  it.each([
    { cost: 50, limit: 2000, expected: "50/2000" },
    { cost: 50, limit: null, expected: "50" },
    { cost: 0, limit: 2000, expected: "0/2000" },
  ])("shows metered usage and its optional budget without treating zero as unmetered ($expected)", async ({ cost, limit, expected }) => {
    const run = snapshot()
    run.usage = { ...run.usage, agents: 2, cost_micros: cost }
    run.budget = { ...run.budget, max_agents: 4, max_cost_micros: limit }
    run.child_agent_count = 2
    mocks.list.mockResolvedValue([run]); mocks.detail.mockResolvedValue(run)
    await mount()
    expect(body().textContent).toContain("代理: 2/4")
    expect(body().textContent).toContain(`金额用量（微单位）: ${expected}`)
    expect(body().textContent).not.toContain("金额用量：未计量")
  })
  it("preserves the start draft on a conflict without claiming a run has already ended", async () => {
    mocks.start.mockRejectedValue(new ApiError("PRIVATE_CONFLICT", 409, "Conflict"))
    await mount(); await choose(); await args('{"file":"keep/me.md"}'); await click(button("启动运行"))
    expect(body().textContent).toContain("编排状态已变化")
    expect(body().textContent).not.toContain("此运行已结束")
    expect(body().textContent).not.toContain("PRIVATE_CONFLICT")
    expect(button("选择编排").textContent).toContain("用户 · r7")
    expect(body().querySelector<HTMLTextAreaElement>("textarea")!.value).toBe('{"file":"keep/me.md"}')
    expect(mocks.start).toHaveBeenCalledTimes(1)
  })
  it("does not assume an ambiguous start failed or automatically replay it", async () => {
    mocks.start.mockRejectedValue(new Error("PRIVATE_BODY"))
    await mount(); await choose(); await args('{"file":"safe.md"}'); await click(button("启动运行"))
    expect(body().textContent).toContain("操作结果尚未确认")
    await click(button("刷新")); expect(mocks.start).toHaveBeenCalledTimes(1)
    expect(body().textContent).not.toContain("PRIVATE_BODY")
  })
  it("reconstructs a running snapshot even when the event tail is unavailable", async () => {
    mocks.list.mockResolvedValue([snapshot("primary", "queued", 1)])
    mocks.detail.mockResolvedValue(snapshot())
    mocks.events.mockRejectedValue(new Error("PRIVATE_EVENT"))
    await mount()
    expect(body().textContent).toContain("运行中")
    expect(body().textContent).toContain("状态可能已过期")
    expect(body().textContent).not.toContain("PRIVATE_EVENT")
    expect(button("取消运行").disabled).toBe(false)
  })
  it("uses snapshot authority and event cursor without synthesizing terminal state from an event", async () => {
    mocks.list.mockResolvedValue([snapshot()])
    mocks.events.mockResolvedValueOnce([{ run_id: "primary-run", sequence: 8, type: "run_cancelled" }]).mockResolvedValue([])
    await mount(); expect(body().textContent).toContain("运行中")
    await click(button("刷新"))
    expect(mocks.events).toHaveBeenLastCalledWith("primary", "primary-run", 8, expect.any(AbortSignal))
    expect(body().textContent).not.toContain("已取消")
  })
  it("fences a pending read and never rolls a confirmed cancellation back to an older snapshot", async () => {
    mocks.list.mockResolvedValue([snapshot()])
    const { unmount } = await mount()
    const oldRead = deferred<WorkflowRunSnapshot[]>()
    mocks.list.mockReturnValueOnce(oldRead.promise).mockResolvedValue([snapshot()])
    await click(button("刷新"))
    const pending = deferred<WorkflowRunSnapshot>(); mocks.cancel.mockReturnValue(pending.promise)
    const cancel = button("取消运行")
    await settle(() => { cancel.click(); cancel.click() })
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith("primary", "primary-run")
    expect(body().textContent).not.toContain("已取消")
    await settle(() => pending.resolve(snapshot("primary", "cancelled", 9)))
    await settle(() => oldRead.resolve([snapshot()]))
    expect(body().textContent).toContain("已取消")
    expect(body().textContent).not.toContain("运行中")
    expect([...body().querySelectorAll("button")].some((item) => item.textContent === "取消运行")).toBe(false)
    unmount()
  })
  it("fences old-session reads and mutation completion when the pane switches sessions", async () => {
    mocks.list.mockResolvedValueOnce([snapshot()])
    const { render } = await mount()
    const pending = deferred<WorkflowRunSnapshot>(); mocks.cancel.mockReturnValue(pending.promise)
    await click(button("取消运行"))
    const oldSignal = mocks.list.mock.calls[0][1] as AbortSignal
    mocks.list.mockImplementation(async (id: string) => [snapshot(id)])
    await render("side")
    expect(oldSignal.aborted).toBe(true)
    expect(mocks.catalog).toHaveBeenLastCalledWith("side", expect.any(AbortSignal))
    await settle(() => pending.resolve(snapshot("primary", "cancelled", 9)))
    expect(body().textContent).toContain("side-run")
    expect(body().textContent).not.toContain("primary-run")
    expect(body().textContent).not.toContain("已取消")
    await click(button("取消运行")); expect(mocks.cancel).toHaveBeenLastCalledWith("side", "side-run")
  })
  it("aborts abandoned list ownership, stops polling and mounts a fresh live owner", async () => {
    vi.useFakeTimers()
    const abandoned = deferred<WorkflowRunSnapshot[]>()
    mocks.list.mockReturnValueOnce(abandoned.promise)
    const first = await mount()
    const abandonedSignal = mocks.list.mock.calls[0][1] as AbortSignal
    first.unmount()
    expect(abandonedSignal.aborted).toBe(true)
    const { unmount } = await mount()
    expect(mocks.list).toHaveBeenCalledTimes(2)
    await settle(() => abandoned.resolve([snapshot("abandoned")]))
    expect(body().textContent).not.toContain("abandoned-run")
    const before = mocks.list.mock.calls.length
    await settle(() => vi.advanceTimersByTime(2000))
    expect(mocks.list).toHaveBeenCalledTimes(before + 1)
    const delayed = deferred<WorkflowRunSnapshot[]>()
    mocks.list.mockReturnValueOnce(delayed.promise)
    await click(button("刷新"))
    const signal = mocks.list.mock.calls.at(-1)![1] as AbortSignal
    unmount()
    expect(signal.aborted).toBe(true)
    const closed = mocks.list.mock.calls.length
    await settle(() => { delayed.resolve([snapshot()]); vi.advanceTimersByTime(10000) })
    expect(mocks.list).toHaveBeenCalledTimes(closed)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })
  it("distinguishes a failed history read from an empty history and keeps errors private", async () => {
    mocks.list.mockRejectedValue(new ApiError("PRIVATE_BODY", 403, "Denied"))
    await mount(); expect(body().textContent).toContain("未获授权")
    expect(body().textContent).not.toContain("还没有编排运行记录")
    expect(body().textContent).not.toContain("PRIVATE_BODY")
    mocks.list.mockResolvedValue([]); await click(button("刷新"))
    expect(body().textContent).toContain("还没有编排运行记录")
    expect(body().textContent).not.toContain("未获授权")
  })
})
