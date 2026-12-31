import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, knownImageRoute, root, supervisor, supervisorRoutes, type Routes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"

const input = "id:message-input"
const queue = "id:guide-send"
const check = "id:check-delivery"
// Receipt actions mount after the failed delivery has been recorded.
const waitForReceiptCheck = (app: App) => app.waitUntil(() => app.shows(check) && app.enabled(check))
const writes = (app: App) => app.requests().filter((r) => r.method === "POST")
const saved = (app: App) => JSON.parse(app.storage()[retentionKey] || "[]")[0]?.value

async function runningChat(id = "one", setup: {
  initial?: object; storage?: Record<string, string>; retry?: boolean
} = {}) {
  const detail = api + "sessions/" + id
  const ultra = id === supervisor
  const session = { ...root, id, is_running: true, activity: "running",
    thinking_mode: ultra ? "ultra" : "standard", root_orchestration_only: ultra, ...setup.initial }
  let change: object = {}, owner = true
  const routes: Routes = {
    ...knownImageRoute,
    ...(ultra ? supervisorRoutes(true, { available: true, readable: true, mutation_enabled: true,
      binding: { supervisor_session_id: supervisor } }) : {}),
    [api + "bootstrap"]: () => owner ? bootstrap : { status: 403 },
    [api + "runs/active"]: { body: { sessions: [{ session_id: id, run_id: "r" }] } },
    [detail]: () => ({ headers: { etag: '"1"' }, body: { session: { ...session, ...change } } }),
    [detail + "/guidance"]: { body: { messages: [] } },
    ["POST " + detail + "/guidance"]: request => setup.retry ? {
      status: 503, body: { activation_retry_required: true, id: JSON.parse(request.body!).id },
    } : ({
      body: { activation_pending: false, id: JSON.parse(request.body!).id },
    }),
  }
  const app = await composerApp(id, routes, setup.storage)
  await app.waitFor(queue)
  return { app, update(next: object) { change = next }, revoke() { owner = false } }
}

async function keepPhoto(app: App) {
  await app.paste(input, { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await app.waitUntil(() => app.enabled("id:save-draft"))
  await app.press("id:save-draft")
  await app.waitFor("id:forget-draft")
}

for (const id of ["one", supervisor]) {
  test("a filled draft waits for guarded chat instead of entering running guidance · " + id, async () => {
    const { app, update } = await runningChat(id)
    await app.press("id:capture")
    await app.press("id:import")
    await app.waitUntil(() => app.value(input) === "imported")
    update({ root_tool_authority_revision: root.root_tool_authority_revision + 1 })
    if (app.enabled(queue)) {
      await app.press(queue)
      await app.waitUntil(() => writes(app).length > 0 || app.shows("id:guide-wait"))
    }
    expect(writes(app)).toEqual([])
    expect(app.enabled(queue)).toBe(false)
    expect(app.shows("id:guide-wait")).toBe(true)
    expect(app.value(input)).toBe("imported")
    expect(app.shows(check)).toBe(false)
  })
}

test("the filled draft survives the run and posts only on explicit guarded send", async () => {
  const { app, update } = await runningChat()
  await app.press("id:capture")
  await app.press("id:import")
  await app.waitUntil(() => app.value(input) === "imported")
  expect(app.enabled(queue)).toBe(false)
  await app.press("id:session-two")
  await app.waitFor("text:Second session")
  update({ is_running: false, activity: "idle" })
  await app.press("id:session-one")
  await app.waitUntil(() => app.enabled("id:send"))
  expect(app.value(input)).toBe("imported")
  expect(writes(app)).toEqual([])
  await app.press("id:send")
  await app.waitUntil(() => app.value(input) === "")
  expect(writes(app).map(r => r.url)).toEqual([api + "chat"])
  const sent = JSON.parse(writes(app)[0].body!)
  expect(sent.message).toBe("imported")
  expect(sent.expected_root_mode.tool_authority_revision).toBe(root.root_tool_authority_revision)
})

for (const change of [
  { root_tool_authority_revision: 17 },
  { root_mode_transition_epoch: 8 },
  { project_id: "other" },
  { workspace_path: "/changed" },
  { model_ref: { provider: "elsewhere", model: root.model } },
  { permission_mode: "bypass" },
  { parent_session_id: "new-parent" },
  { plan_mode: { status: "awaiting_approval" } },
  { thinking_mode: "ultra", root_orchestration_only: true },
  { has_pending_question: true },
  { owner: false },
]) {
  test("a retained upload stays local on changed guidance · " + Object.keys(change)[0], async () => {
    const { app, update, revoke } = await runningChat()
    await keepPhoto(app)
    await app.waitUntil(() => app.enabled(queue))
    const original = saved(app)
    if ("owner" in change) revoke()
    else update(change)
    await app.press(queue)
    await app.waitUntil(() => writes(app).length > 0 || app.shows("text:操作未确认，请核对最新状态后再试。"))
    expect(writes(app).map(r => r.url)).toEqual([])
    expect(saved(app)).toEqual(original)
    expect(app.shows("id:photo-0")).toBe(true)
    expect(app.shows(check)).toBe(false)
  })
}

test("ordinary typing still queues with the existing Bamboo guidance contract", async () => {
  const { app } = await runningChat()
  await app.type(input, "manual")
  await app.waitUntil(() => app.enabled(queue))
  await app.press(queue)
  await app.waitUntil(() => app.value(input) === "")
  expect(writes(app).map(r => r.url)).toEqual([api + "sessions/one/guidance"])
  const item = JSON.parse(writes(app)[0].body!)
  expect(item).toEqual({ id: item.id, text: "manual", mode: "after_round", images: [] })
  expect(item.id.length).toBe(36)
})

test("a manually selected saved image cannot enter the queue of a ticket-bound Ultra Supervisor", async () => {
  const { app } = await runningChat(supervisor)
  await keepPhoto(app)
  expect(app.enabled(queue)).toBe(false)
  expect(app.shows("id:guide-wait")).toBe(true)
  expect(saved(app).delivery).toBe(undefined)
  expect(app.shows("id:photo-0")).toBe(true)
  expect(writes(app)).toEqual([])
})

test("a legacy queue receipt remains reviewable without granting an unverified retry", async () => {
  const { app } = await runningChat("one", { retry: true })
  await keepPhoto(app)
  await app.waitUntil(() => app.enabled(queue))
  await app.press(queue)
  await waitForReceiptCheck(app)
  const storage = app.storage(), records = JSON.parse(storage[retentionKey])
  delete records[0].value.delivery.guidanceTarget
  const { app: next } = await runningChat("one", { storage: { ...storage, [retentionKey]: JSON.stringify(records) } })
  await next.waitFor("id:restore-draft")
  await next.press("id:restore-draft")
  await next.waitFor("id:photo-0")
  expect(next.enabled(queue)).toBe(false)
  expect(next.shows("id:guide-changed")).toBe(true)
  expect(next.enabled(check)).toBe(true)
  expect(writes(next)).toEqual([])
})

test("an activation retry cannot follow a changed destination across restarts", async () => {
  const initial = { project_id: "project-25", workspace_path: "/private/example" }
  const { app } = await runningChat("one", { initial, retry: true })
  await keepPhoto(app)
  await app.waitUntil(() => app.enabled(queue))
  await app.press(queue)
  await waitForReceiptCheck(app)
  const before = app.storage()
  expect(before[retentionKey].includes(initial.workspace_path)).toBe(false)
  expect(before[retentionKey].includes(initial.project_id)).toBe(false)
  const original = writes(app)[0].body!
  expect(Object.keys(JSON.parse(original)).sort()).toEqual(["id", "images", "mode", "text"])
  for (const change of [{ project_id: "new" }, { root_tool_authority_revision: 25 }]) {
    const { app: other } = await runningChat("one", { initial: { ...initial, ...change }, storage: before })
    await other.waitFor("id:restore-draft")
    await other.press("id:restore-draft")
    await other.waitFor("id:photo-0")
    if (other.enabled(queue)) {
      await other.press(queue)
      await other.waitUntil(() => !!writes(other).length || other.shows("id:guide-changed"))
    }
    expect(writes(other).length).toBe(0)
    expect(other.enabled(queue)).toBe(false)
    expect(other.shows("id:guide-changed")).toBe(true)
    expect(other.enabled(check)).toBe(true)
    expect(other.storage()[retentionKey]).toBe(before[retentionKey])
  }
  const { app: same } = await runningChat("one", { initial, storage: before })
  await same.waitFor("id:restore-draft")
  await same.press("id:restore-draft")
  await same.waitUntil(() => same.enabled(queue))
  await same.press(queue)
  await same.waitUntil(() => !same.shows("id:photo-0") && !same.storage()[retentionKey])
  expect(writes(same).map(r => r.body)).toEqual([original])
})
