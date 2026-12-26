import { render } from "@solidjs/web"
import { createSignal, flush } from "solid-js"
import { afterEach, expect, it, vi } from "vitest"
import { ApiError } from "@services/api"
import { NetworkRequestError, RequestTimeoutError } from "@services/api/errors"
import { uiText } from "@shared/i18n/text"
import type { ManagedSessionsResponse } from "@services/supervisorScope/managedSessions"
import type { ManagedSessionsDependencies } from "./createSupervisorManagedSessions"
import { SupervisorManagedSessionsDialog, SupervisorManagedSessionsPanel } from "./SupervisorManagedSessions"
import { currentUserManagedSessionsFixture } from "@services/supervisorScope/testFixtures"
vi.mock("@kobalte/core/dialog", async () => {
  const { createRequire } = await vi.importActual<{
    createRequire: (url: string) => { resolve: (specifier: string) => string }
  }>("node:module")
  const entry = createRequire(import.meta.url).resolve("@kobalte/core/dialog")
  return vi.importActual(entry.replace(/\.jsx$/, ".js"))
})
vi.mock("@lucide/solid", () => {
  const Icon = () => null
  return { X: Icon, RefreshCw: Icon, MessagesSquare: Icon, FolderClosed: Icon, ChevronRight: Icon, UserRound: Icon,
    ShieldCheck: Icon, ShieldAlert: Icon, Unlink: Icon, Plus: Icon, CircleAlert: Icon, Minus: Icon }
})

const roots: Array<() => void> = []
afterEach(() => { for (const dispose of roots.splice(0)) dispose(); document.body.replaceChildren() })

function dispatch(action: () => void) {
  action()
  flush()
}

async function settle(action: () => unknown) {
  await action()
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve()
    flush()
  }
}

async function mountView(renderView: Parameters<typeof render>[0]) {
  const container = document.body.appendChild(document.createElement("div"))
  roots.push(render(renderView, container))
  await settle(() => {})
}
const fixture = (): ManagedSessionsResponse => ({ capabilities: { managed_sessions_http_v1: true }, scope: { supervisor: { session_id: "bamboo-default-supervisor", incarnation_id: "11111111-1111-4111-8111-111111111111" }, state_revision: 4, allowed_projects: ["p1"] },
  sessions: [
    { session_id: "a", link_revision: 1, enabled: true, authorized: true, target_created_at: "2026-10-25T00:00:00Z", target_project_id: "p1", target_metadata_version: 0 },
    { session_id: "stale", link_revision: 2, enabled: true, authorized: false, target_created_at: "2026-10-25T00:00:00Z", target_project_id: "p1", target_metadata_version: 0 },
    { session_id: "detached", link_revision: 3, enabled: false, authorized: false, target_created_at: "2026-10-25T00:00:00Z", target_project_id: "p1", target_metadata_version: 0 },
  ], owner_authorization: { available: true, required: true, kind: "existing_access", http_registration: false, code: null } })
const button = (key: Parameters<typeof uiText>[0], scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>("button")].find((element) => element.textContent === uiText(key))!
async function mount(options: { canonical?: ManagedSessionsResponse; panel?: boolean; unavailable?: boolean; read?: ManagedSessionsDependencies["read"] } = {}) {
  const canonical = options.canonical ?? fixture(), close = vi.fn(), select = vi.fn()
  const dependencies: ManagedSessionsDependencies = { read: options.read ?? vi.fn(async () => { if (options.unavailable) throw new ApiError("old", 404, ""); return canonical }),
    candidates: vi.fn(async () => ({ sessions: ["a", "stale", "detached", "new"].map((id) => ({ session_id: id, title: `Target ${id}`, project_id: "p1", model: "independent-model", is_running: false })), nextOffset: null })),
    update: vi.fn(async () => { throw new Error("lost response") }) }
  await mountView(() => {
    const [open, setOpen] = createSignal(true)
    return options.panel ? <SupervisorManagedSessionsPanel active onSelectSession={select} dependencies={dependencies} /> : <SupervisorManagedSessionsDialog open={open()} onOpenChange={(next) => { setOpen(next); close(next) }} dependencies={dependencies} />
  })
  return { dependencies, close, select }
}
it("browses current-user Root/Child sessions without displaying Project authorization or attach/detach", async () => {
  const h = await mount({ canonical: currentUserManagedSessionsFixture("child-a") })
  expect(document.querySelectorAll('[data-managed-session]')).toHaveLength(2)
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_current_user_description"))
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_legacy_links", { count: 1 }))
  expect(document.body.textContent).not.toContain(uiText("supervisor_sessions_no_scope"))
  expect(button("supervisor_sessions_attach")).toBeUndefined(); expect(button("supervisor_sessions_detach")).toBeUndefined()
  expect(button("supervisor_sessions_more")).toBeDefined()
  expect(h.dependencies.candidates).not.toHaveBeenCalled(); expect(h.dependencies.update).not.toHaveBeenCalled()
})
it("opens the selected current-user Child through existing navigation without manufacturing a target grant", async () => {
  const h = await mount({ canonical: currentUserManagedSessionsFixture(), panel: true })
  const child = document.querySelector('[data-managed-session="child-a"]')!
  expect(child.textContent).toContain("Child")
  await settle(async () => button("supervisor_sessions_open", child).click())
  expect(h.select).toHaveBeenCalledExactlyOnceWith("child-a", { target: currentUserManagedSessionsFixture().sessions[1]!.current_user_target, supervisor: currentUserManagedSessionsFixture().scope.supervisor }, expect.any(Function)); expect(h.dependencies.update).not.toHaveBeenCalled()
})
it("distinguishes canonical authorized, stale and detached rows with explicit review before any write", async () => {
  const h = await mount()
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_authorized"))
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_reconfirm"))
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_detached"))
  expect(document.body.textContent).toContain("independent-model")
  const row = document.querySelector('[data-managed-session="stale"]')!
  dispatch(() => button("supervisor_sessions_reconfirm_action", row).click())
  expect(document.querySelector('[data-testid="managed-session-review"]')?.textContent).toContain("Target stale")
  expect(h.dependencies.update).not.toHaveBeenCalled()
  dispatch(() => button("cancel_2cd0f3be").click())
  expect(document.querySelector('[data-testid="managed-session-review"]')).toBeNull()
  expect(h.dependencies.update).not.toHaveBeenCalled()
})
it("shows unavailable target authority without an enabled add action, retaining detach", async () => {
  const canonical = fixture()
  const h = await mount({ canonical: { ...canonical, sessions: [{ ...canonical.sessions[0]!, authorized: false, authorization_error: "target_authority_unavailable" }] } })
  const row = document.querySelector('[data-managed-session="a"]')!
  expect(row.textContent).toContain(uiText("supervisor_sessions_unverified"))
  expect(button("supervisor_sessions_attach", row).disabled).toBe(true)
  expect(button("supervisor_sessions_detach", row).disabled).toBe(false)
  dispatch(() => button("supervisor_sessions_detach", row).click())
  expect(h.dependencies.update).not.toHaveBeenCalled()
})
it("keeps a lost mutation outcome unconfirmed and refreshes without replaying", async () => {
  const h = await mount(), row = document.querySelector('[data-managed-session="new"]')!
  dispatch(() => button("supervisor_sessions_attach", row).click())
  await settle(async () => button("supervisor_sessions_confirm").click())
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_unknown"))
  expect(document.body.textContent).not.toContain(uiText("supervisor_sessions_saved"))
  await settle(async () => button("supervisor_scope_refresh").click())
  expect(h.dependencies.update).toHaveBeenCalledTimes(1)
})
it("keeps old backend management unsupported without inventing an empty authorized list", async () => {
  const h = await mount({ unavailable: true })
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_unsupported"))
  expect(document.body.textContent).not.toContain(uiText("supervisor_sessions_empty"))
  expect(document.querySelectorAll('[data-managed-session]')).toHaveLength(0)
  expect(h.dependencies.update).not.toHaveBeenCalled()
})
it.each([
  ["503", new ApiError("unavailable", 503, "")],
  ["502", new ApiError("bad gateway", 502, "")],
  ["network", new NetworkRequestError()],
  ["timeout", new RequestTimeoutError()],
])("keeps a %s read failure transient with an invitation to refresh", async (_label, failure) => {
  const read: ManagedSessionsDependencies["read"] = vi.fn(async () => { throw failure })
  await mount({ panel: true, read })
  const panel = document.querySelector('[data-testid="supervisor-managed-panel"]')!
  expect(panel.querySelector('[role="alert"]')?.textContent).toBe(uiText("supervisor_sessions_unavailable"))
  expect(panel.textContent).not.toContain(uiText("supervisor_sessions_read_failed"))
})
it("reports an unclassified read failure without inventing a cause", async () => {
  const read: ManagedSessionsDependencies["read"] = vi.fn(async () => { throw new Error("unexpected failure") })
  await mount({ panel: true, read })
  const panel = document.querySelector('[data-testid="supervisor-managed-panel"]')!
  expect(panel.querySelector('[role="alert"]')?.textContent).toBe(uiText("supervisor_sessions_read_failed"))
  expect(panel.textContent).not.toContain(uiText("supervisor_sessions_unavailable"))
})
it("names a vanished Project distinctly from a generic read failure", async () => {
  const read: ManagedSessionsDependencies["read"] = vi.fn(async () => { throw new ApiError("gone", 404, "", JSON.stringify({ code: "project_unavailable" })) })
  await mount({ panel: true, read })
  const panel = document.querySelector('[data-testid="supervisor-managed-panel"]')!
  expect(panel.querySelector('[role="alert"]')?.textContent).toBe(uiText("supervisor_sessions_project_unavailable"))
  expect(panel.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(panel.textContent).not.toContain(uiText("supervisor_sessions_unavailable"))
})
it("makes managed independent sessions the panel contents and opens the selected target", async () => {
  const h = await mount({ panel: true })
  const panel = document.querySelector('[data-testid="supervisor-managed-panel"]')!
  expect(panel.textContent).toContain("Target a"); expect(panel.textContent).not.toContain("Target new")
  await settle(async () => button("supervisor_sessions_open", panel.querySelector('[data-managed-session="a"]')!).click())
  expect(h.select).toHaveBeenCalledExactlyOnceWith("a", undefined, expect.any(Function)); expect(h.dependencies.update).not.toHaveBeenCalled()
})

it.each([true, false])("keeps the focused managed row through an unavailable refresh with panel=%s", async (panel) => {
  let rejectRead!: (error: unknown) => void
  const delayed = new Promise<ManagedSessionsResponse>((_resolve, reject) => { rejectRead = reject })
  const read = vi.fn().mockResolvedValueOnce(fixture()).mockReturnValueOnce(delayed)
  const h = await mount({ panel, read })
  const surface = document.querySelector(panel ? '[data-testid="supervisor-managed-panel"]' : '[role="dialog"]')!
  const row = surface.querySelector('[data-managed-session="a"]')!
  const action = button(panel ? "supervisor_sessions_open" : "supervisor_sessions_detach", row)
  const refresh = panel ? surface.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("supervisor_sessions_refresh")}"]`)!
    : button("supervisor_scope_refresh", surface)

  action.focus()
  await settle(() => refresh.click())
  expect(action.disabled).toBe(false)
  expect(action.getAttribute("aria-disabled")).toBe("true")
  expect(document.activeElement).toBe(action)
  expect(surface.textContent).toContain(uiText("supervisor_sessions_refreshing"))
  expect(surface.textContent).not.toContain(uiText("supervisor_sessions_loading"))

  await settle(() => rejectRead(new ApiError("unavailable", 503, "")))
  expect(surface.querySelector('[data-managed-session="a"]')).toBe(row)
  expect(surface.textContent).toContain("Target a")
  expect(surface.textContent).toContain(uiText("supervisor_sessions_last_known"))
  expect(document.activeElement).toBe(action)
  await settle(() => action.click())
  expect(h.select).not.toHaveBeenCalled()
  expect(h.dependencies.update).not.toHaveBeenCalled()
  expect(surface.querySelector('[data-testid="managed-session-review"]')).toBeNull()
})


it("opens a later current-user page directly from Browse using the observed target", async () => {
  const first = currentUserManagedSessionsFixture("child-a"), old = first.sessions[1]!, target = { ...old.current_user_target!, session_id: "later-child" }
  const later = { ...first, next_after: null, sessions: [{ ...old, session_id: "later-child", current_user_target: target }] }
  const read: ManagedSessionsDependencies["read"] = async (_signal, page) => page?.after ? later : first
  const h = await mount({ panel: true, read })
  await settle(async () => button("supervisor_sessions_browse").click())
  const dialog = document.querySelector('[data-testid="supervisor-managed-sessions"]')!
  await settle(async () => button("supervisor_sessions_more", dialog).click())
  const row = dialog.querySelector('[data-managed-session="later-child"]')!
  expect(row).not.toBeNull()
  await settle(async () => button("supervisor_sessions_open", row).click())
  expect(h.select).toHaveBeenCalledExactlyOnceWith("later-child", { target, supervisor: first.scope.supervisor }, expect.any(Function))
})
it("returns keyboard focus to a stable control when the last directory page loads", async () => {
  const first = currentUserManagedSessionsFixture("child-a"), later = { ...first, next_after: null, sessions: [] }
  const read: ManagedSessionsDependencies["read"] = async (_signal, page) => page?.after ? later : first
  await mount({ panel: true, read })
  const panel = document.querySelector('[data-testid="supervisor-managed-panel"]')!
  const more = button("supervisor_sessions_more", panel); more.focus(); expect(document.activeElement).toBe(more)
  await settle(async () => more.click())
  await vi.waitFor(() => expect(document.activeElement).toBe(button("supervisor_sessions_browse", panel)))
})


it("keeps current-user Open disabled when owner access is unavailable", async () => {
  const canonical = currentUserManagedSessionsFixture(), h = await mount({ panel: true, canonical: { ...canonical, owner_authorization: { ...canonical.owner_authorization, available: false } } })
  const row = document.querySelector('[data-managed-session="child-a"]')!
  const open = button("supervisor_sessions_open", row)
  expect(open.disabled).toBe(true); await settle(async () => open.click()); expect(h.select).not.toHaveBeenCalled()
})
it("preserves useful keyboard focus when Browse loads its last page", async () => {
  const first = currentUserManagedSessionsFixture("child-a"), later = { ...first, next_after: null, sessions: [] }
  const read: ManagedSessionsDependencies["read"] = async (_signal, page) => page?.after ? later : first
  await mount({ panel: true, read }); await settle(async () => button("supervisor_sessions_browse").click())
  const dialog = document.querySelector('[data-testid="supervisor-managed-sessions"]')!, surface = dialog.closest('[role="dialog"]')!
  const more = button("supervisor_sessions_more", dialog); more.focus(); expect(document.activeElement).toBe(more)
  await settle(async () => more.click())
  await vi.waitFor(() => expect(document.activeElement).toBe(button("supervisor_scope_refresh", surface)))
})


it("withdraws conflicting directory rows and keeps them unavailable if refresh fails", async () => {
  const first = currentUserManagedSessionsFixture("child-a")
  const changed = { ...first, scope: { ...first.scope, supervisor: { ...first.scope.supervisor, incarnation_id: "22222222-2222-4222-8222-222222222222" } } }
  let initial = true
  const read: ManagedSessionsDependencies["read"] = async (_signal, page) => {
    if (page?.after) return changed
    if (initial) { initial = false; return first }
    throw new ApiError("unavailable", 503, "")
  }
  const h = await mount({ panel: true, read }), panel = document.querySelector('[data-testid="supervisor-managed-panel"]')!
  await settle(async () => button("supervisor_sessions_more", panel).click())
  expect(panel.querySelectorAll('[data-managed-session]')).toHaveLength(0)
  expect(panel.textContent).toContain(uiText("supervisor_sessions_conflict"))
  await settle(async () => panel.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("supervisor_sessions_refresh")}"]`)!.click())
  expect(panel.querySelectorAll('[data-managed-session]')).toHaveLength(0); expect(h.select).not.toHaveBeenCalled()
})


it("invalidates an in-flight open as soon as its directory is refreshed", async () => {
  const first = currentUserManagedSessionsFixture(), pending = new Promise<boolean>(() => {}), select = vi.fn((_id: string, _selection?: unknown, _current?: () => boolean) => pending)
  let calls = 0
  const dependencies: ManagedSessionsDependencies = { read: vi.fn(async () => { if (++calls > 1) throw new ApiError("denied", 403, ""); return first }), candidates: vi.fn(), update: vi.fn() }
  await mountView(() => <SupervisorManagedSessionsPanel active onSelectSession={select} dependencies={dependencies} />)
  const row = document.querySelector('[data-managed-session="child-a"]')!
  await settle(async () => button("supervisor_sessions_open", row).click())
  const guard = select.mock.calls[0]![2] as (() => boolean) | undefined
  expect(typeof guard).toBe("function"); expect(guard!()).toBe(true)
  const refresh = document.querySelector<HTMLButtonElement>(`button[aria-label="${uiText("supervisor_sessions_refresh")}"]`)!
  await settle(async () => refresh.click()); expect(guard!()).toBe(false)
})


it("can open a fresh Browse result while the panel's initial directory read is pending", async () => {
  const fixture = currentUserManagedSessionsFixture(), pending = new Promise<ManagedSessionsResponse>(() => {}), select = vi.fn()
  let calls = 0
  const dependencies: ManagedSessionsDependencies = { read: vi.fn(async () => ++calls === 1 ? pending : fixture), candidates: vi.fn(), update: vi.fn() }
  await mountView(() => <SupervisorManagedSessionsPanel active onSelectSession={select} dependencies={dependencies} />)
  await settle(async () => button("supervisor_sessions_manage").click())
  const dialog = document.querySelector('[data-testid="supervisor-managed-sessions"]')!, row = dialog.querySelector('[data-managed-session="child-a"]')!
  await settle(async () => button("supervisor_sessions_open", row).click())
  expect(select).toHaveBeenCalledExactlyOnceWith("child-a", { target: fixture.sessions[1]!.current_user_target, supervisor: fixture.scope.supervisor }, expect.any(Function))
})


it("lets a fresh Browse observation open after an earlier panel read failed", async () => {
  const fixture = currentUserManagedSessionsFixture(), select = vi.fn(); let calls = 0
  const dependencies: ManagedSessionsDependencies = { read: vi.fn(async () => { if (++calls === 1) throw new ApiError("denied", 403, ""); return fixture }), candidates: vi.fn(), update: vi.fn() }
  await mountView(() => <SupervisorManagedSessionsPanel active onSelectSession={select} dependencies={dependencies} />)
  await settle(async () => button("supervisor_sessions_manage").click())
  const dialog = document.querySelector('[data-testid="supervisor-managed-sessions"]')!, row = dialog.querySelector('[data-managed-session="child-a"]')!
  await settle(async () => button("supervisor_sessions_open", row).click())
  expect(select).toHaveBeenCalledExactlyOnceWith("child-a", { target: fixture.sessions[1]!.current_user_target, supervisor: fixture.scope.supervisor }, expect.any(Function))
})
it("invalidates a Browse open when an older pending panel read reports a denial", async () => {
  const fixture = currentUserManagedSessionsFixture(); let rejectInitial!: (error: unknown) => void
  const pending = new Promise<ManagedSessionsResponse>((_resolve, reject) => { rejectInitial = reject }); let calls = 0
  const select = vi.fn((_id: string, _selection?: unknown, _guard?: () => boolean) => new Promise<boolean>(() => {}))
  const dependencies: ManagedSessionsDependencies = { read: vi.fn(async () => ++calls === 1 ? pending : fixture), candidates: vi.fn(), update: vi.fn() }
  await mountView(() => <SupervisorManagedSessionsPanel active onSelectSession={select} dependencies={dependencies} />)
  await settle(async () => button("supervisor_sessions_manage").click())
  const dialog = document.querySelector('[data-testid="supervisor-managed-sessions"]')!, row = dialog.querySelector('[data-managed-session="child-a"]')!
  await settle(async () => button("supervisor_sessions_open", row).click())
  const guard = select.mock.calls[0]![2]!; expect(guard()).toBe(true)
  await settle(async () => { rejectInitial(new ApiError("denied", 403, "")); await Promise.resolve() }); expect(guard()).toBe(false)
})


it.each([undefined, false])("explains and disables managed opening when bound history is unavailable (%s)", async (available) => {
  const canonical = currentUserManagedSessionsFixture()
  const capabilities = { ...canonical.capabilities, current_user_bound_history_v1: available }
  const h = await mount({ canonical: { ...canonical, capabilities }, panel: true })
  expect(document.body.textContent).toContain(uiText("supervisor_sessions_bound_history_unsupported"))
  const row = document.querySelector('[data-managed-session="child-a"]')!
  expect(button("supervisor_sessions_open", row).disabled).toBe(true)
  await settle(async () => button("supervisor_sessions_open", row).click())
  expect(h.select).not.toHaveBeenCalled()
})
