import { reviewProposal } from "./WorkflowPanel"
import { browserFrame, webAddress } from "./BrowserPanel"
import { test, open, expect, type App, type OpenOptions } from "nsh/test"
import { chooseSplit } from "./chatMenuHarness"
import { pressWhenReady } from "./settingsTestActions"
import { boundId, operationId, settledEpoch } from "./RootMode"
import { goalReview } from "./GoalReview"

const base = "http://127.0.0.1:19365",
  api = base + "/api/v1/",
  session = api + "sessions/one"
const proof = "1b".repeat(32)
const snap = {
  id: "one",
  kind: "root",
  activity: "idle",
  title: "原生界面设计",
  is_running: false,
  permission_mode: "default",
  has_pending_question: false,
  execution_compatibility: { execution_allowed: true },
  root_mode_birth_token: proof,
  root_mode_transition_epoch: 2,
  root_orchestration_only: false,
  thinking_mode: "standard",
  reasoning_effort: "high",
}
export function stub(): Exclude<NonNullable<OpenOptions["network"]>, string> {
  return {
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [snap], total: 1 } },
    [base + "/v1/bamboo/provider-catalog"]: { body: { providers: [], models: [] } },
    [api + "bootstrap"]: {
      body: {
        schema_version: 1,
        api: { canonical_base_path: "/api/v1" },
        server: { product: "bamboo" },
        auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
      },
    },
    [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
    [session]: { headers: { etag: '"2"' }, body: { session: snap } },
    [api + "history/one"]: { status: 404 },
    [session + "/history?projection=messages"]: {
      body: {
        session_id: "one",
        is_delta: false,
        projection: "messages",
        total_message_count: 0,
        truncated: false,
        messages: [],
      },
    },
  }
}
test("a pasted picture has a preview and is sent exactly once even with no text", async () => {
  const network = stub()
  network["POST " + api + "chat"] = { body: { session_id: "one", status: "accepted" } }
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: { "lotus.backend": base },
    network,
  })
  await app.waitUntil(() => app.enabled("id:attach-photo"))
  await app.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await app.press("id:photo-0")
  await app.waitFor("id:image-preview")
  await app.press("id:zoom-image-plus")
  await app.waitFor("text:125%")
  await app.press("id:zoom-image-reset")
  await app.waitUntil(() => !app.enabled("id:zoom-image-minus"))
  await app.press("id:close-preview")
  await app.waitUntil(() => !app.shows("id:image-preview"))
  await app.press("id:send")
  await app.waitUntil(() => !app.shows("id:draft-images"))
  const submitted = app.requests().filter((r) => r.url === api + "chat")
  expect(submitted.length).toBe(1)
  const body = JSON.parse(submitted[0].body!)
  expect(body.message).toBe("")
  expect(body.images.length).toBe(1)
  expect(body.images[0].base64.length > 10).toBe(true)
  expect(Object.keys(body.images[0]).sort()).toEqual(["base64", "name", "size", "type"])
})
test("mode operation identifiers must include the exact authority epoch", () => {
  const id = operationId(31)
  expect(id.startsWith("31:")).toBe(true)
  expect(boundId(id, 31)).toBe(true)
  expect(boundId(id, 30)).toBe(false)
  expect(boundId(id.slice(3), 31)).toBe(false)
  expect(boundId("031:" + id.slice(3), 31)).toBe(false)
})
test("a mode receipt is scoped to its exact operation, epoch and requested mode", () => {
  const op = { id: "a", birth: proof, epoch: 10, enabled: true }
  const good = {
    status: "committed",
    operation_id: "a",
    expected_epoch: 10,
    resulting_epoch: 11,
    root_tool_authority_revision: 1,
    thinking_mode_at_completion: "ultra",
    enabled_at_completion: true,
  }
  expect(settledEpoch(good, op)).toBe(11)
  for (const delta of [
    { operation_id: "b" },
    { resulting_epoch: 12 },
    { expected_epoch: 9 },
    { enabled_at_completion: false },
    { thinking_mode_at_completion: "standard" },
    { root_tool_authority_revision: null },
  ])
    expect(settledEpoch({ ...good, ...delta }, op)).toBe(null)
})

function openSession(routes: ReturnType<typeof stub>, caps: string[] = [], selected = "one") {
  const network = stub()
  const initial = network[api + "bootstrap"] as { body: Record<string, unknown> }
  initial.body.capabilities = caps
  return open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: { "lotus.backend": base, ["lotus.session." + base]: selected },
    network: { ...network, ...routes },
  })
}
async function opened(routes: ReturnType<typeof stub> = {}, caps: string[] = [], selected = "one") {
  const app = await openSession(routes, caps, selected)
  await app.waitFor("id:permission")
  await app.waitUntil(() => app.enabled("id:permission"))
  return app
}

test("the Root transition persists one epoch-bound operation and uses recovery after a lost response", async () => {
  let transitioned = false
  const app = await opened({
    [session]: () => ({
      headers: { etag: '"2"' },
      body: {
        session: transitioned
          ? { ...snap, root_orchestration_only: true, thinking_mode: "ultra", root_mode_transition_epoch: 3 }
          : snap,
      },
    }),
    ["POST " + session + "/root-mode-operations/*"]: (r) => {
      const action = r.url.slice((session + "/root-mode-operations/").length).split("/")
      const id = decodeURIComponent(action[0])
      if (action[1] !== "recover") return { error: "offline" }
      transitioned = true
      return {
        body: {
          status: "committed",
          operation_id: id,
          expected_epoch: 2,
          resulting_epoch: 3,
          root_tool_authority_revision: 2,
          enabled_at_completion: true,
          thinking_mode_at_completion: "ultra",
        },
      }
    },
  })
  await app.press("id:model-effort-picker")
  await app.press("id:effort-levels")
  await app.press("id:effort-option-ultra")
  await app.waitFor("text:Ultra")
  const calls = app.requests().filter((r) => r.url.includes("root-mode-operations"))
  expect(calls.length).toBe(2)
  expect(calls[1].url).toBe(calls[0].url + "/recover")
  expect(boundId(decodeURIComponent(calls[0].url.split("/").at(-1)!), 2)).toBe(true)
  expect(calls[1].body).toBe(calls[0].body)
  expect(JSON.parse(calls[0].body!)).toEqual({
    birth_token: proof,
    expected_epoch: 2,
    enabled: true,
    thinking_mode: "ultra",
  })
  expect(app.requests().some((r) => r.url === api + "chat")).toBe(false)
})

test("legacy mode records recover exactly once and retire their identifying storage key", async () => {
  const key = "lotus.mode.v1." + session
  const id = operationId(2)
  const route = session + "/root-mode-operations/" + encodeURIComponent(id) + "/recover"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: {
      "lotus.backend": base,
      ["lotus.session." + base]: "one",
      [key]: JSON.stringify({ id, birth: proof, epoch: 2, enabled: true }),
    },
    network: {
      ...stub(),
      [session]: {
        headers: { etag: '"3"' },
        body: {
          session: { ...snap, root_orchestration_only: true, thinking_mode: "ultra", root_mode_transition_epoch: 3 },
        },
      },
      ["POST " + route]: {
        body: {
          status: "committed",
          operation_id: id,
          expected_epoch: 2,
          resulting_epoch: 3,
          root_tool_authority_revision: 2,
          enabled_at_completion: true,
          thinking_mode_at_completion: "ultra",
        },
      },
    },
  })
  await app.waitFor("text:Ultra")
  expect(
    app
      .requests()
      .filter((r) => r.url.includes("root-mode-operations"))
      .map((r) => r.url),
  ).toEqual([route])
  expect(Object.keys(app.storage()).filter((k) => k.startsWith("lotus.mode."))).toEqual([])
})

test("the workbench binds a preview to the observed workspace, project and session creation time", async () => {
  const t = "2026-12-01T09:00:00Z"
  const app = await opened(
    {
      [session]: {
        headers: { etag: '"2"' },
        body: { session: { ...snap, workspace_path: "/demo", created_at: t, project_id: "p" } },
      },
      ["POST " + api + "workspace/files"]: {
        body: [{ path: "/demo/README.md", name: "README.md", is_directory: false }],
      },
      ["POST " + session + "/file-preview"]: { headers: { "content-type": "text/plain" }, body: "hello native" },
    },
    ["sessions.file_preview.v1"],
  )
  await app.press("id:workspace-files")
  await app.press("id:workspace-files-open")
  await app.waitFor("id:file-/demo/README.md")
  await app.press("id:file-/demo/README.md")
  await app.waitFor("id:file-preview")
  const calls = app.requests().filter((r) => r.url === session + "/file-preview")
  expect(calls.length).toBe(1)
  expect(JSON.parse(calls[0].body!)).toEqual({
    expected_created_at: t,
    expected_workspace: "/demo",
    expected_project_id: "p",
    path: "/demo/README.md",
  })
})

test("a workspace panel left open across selection reloads once the new workspace arrives", async () => {
  const two = { ...snap, id: "two", title: "第二会话" }
  const app = await opened({
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [snap, two], total: 2 } },
    [session]: { headers: { etag: '"2"' }, body: { session: { ...snap, workspace_path: "/one" } } },
    [api + "sessions/two"]: { body: { session: { ...two, workspace_path: "/two" } } },
    ["POST " + api + "workspace/files"]: (r) => {
      const path = JSON.parse(r.body!).path
      return { body: [{ path: path + "/README.md", name: "README.md", is_directory: false }] }
    },
  })
  await app.press("id:workspace-files")
  await app.press("id:workspace-files-open")
  await app.waitFor("id:file-/one/README.md")
  await app.press("id:session-two")
  await app.waitFor("id:file-/two/README.md")
  expect(app.shows("id:file-/one/README.md")).toBe(false)
})
test("a missing Bamboo browser service cannot start a local fallback or silently change the profile", async () => {
  const endpoint = api + "browser/sessions/one"
  const app = await opened({ ["PUT " + endpoint]: { status: 503, body: { error: { code: "browser_unavailable" } } } })
  await app.press("id:more-chat")
  await app.press("id:chat-menu-browser")
  await app.press("id:browser-clean")
  await app.waitFor("text:当前 Bamboo 的浏览器服务不可用。请检查主机上的浏览器运行环境后重试。")
  expect(app.requests().filter((r) => r.url.startsWith(endpoint)).length).toBe(1)
  expect(app.shows("id:browser-surface")).toBe(false)
})
for (const [width, height] of [
  [400, 732],
  [1000, 720],
]) {
  test(`browser fits a ${width}x${height} viewport to the full panel and maps clicks to the host`, async () => {
    const endpoint = api + "browser/sessions/one"
    const tab = { tab_id: "main", active: true, title: "测试页面", url: "https://example.test/" }
    const page = {
      body: {
        title: tab.title,
        url: tab.url,
        active_tab_id: tab.tab_id,
        tabs: [tab],
        page_epoch: 3,
        frame_seq: 1,
        viewport: { width, height },
        profile_mode: "clean",
        storage_shared: false,
      },
    }
    const app = await opened({
      ["PUT " + endpoint]: page,
      [endpoint]: page,
      [endpoint + "/frame?after=0&wait_ms=1500"]: {
        headers: {
          "content-type": "image/jpeg",
          "X-Viewport-Width": String(width),
          "X-Viewport-Height": String(height),
          "X-Frame-Seq": "1",
          "X-Page-Epoch": "3",
          "X-Tab-Id": tab.tab_id,
        },
        // NSH's network stub sends text or JSON. Layout reads the viewport headers.
        body: "frame",
      },
      [endpoint + "/frame?after=1&wait_ms=1500"]: { status: 204 },
      ["POST " + endpoint + "/input"]: page,
    })
    await app.press("id:more-chat")
    await app.press("id:chat-menu-browser")
    await app.press("id:browser-clean")
    await app.waitFor("id:browser-frame")
    const surface = app.layout("id:browser-surface")!
    for (const id of ["browser-type", "browser-write", "browser-enter"]) expect(app.shows("id:" + id)).toBe(false)
    const viewport = app.layout("id:browser-viewport")!
    expect(viewport.y).toBe(80)
    expect(viewport.height).toBe(812 - 80)
    expect(viewport.width).toBe(app.layout("id:right-panel")!.width - 1)
    expect(app.shows("id:browser-dom")).toBe(false)
    expect(app.shows("id:open-tools")).toBe(false)
    for (const frame of [surface, viewport]) {
      expect(frame.hidden || frame.clipped).toBe(false)
      expect(frame.width > 0 && frame.height > 0 && frame.x >= 0 && frame.y >= 0).toBe(true)
      expect(frame.x + frame.width <= 1180 && frame.y + frame.height <= 812).toBe(true)
    }
    expect(surface.y + surface.height <= viewport.y + viewport.height).toBe(true)
    expect(Math.abs(surface.width / surface.height - width / height) < 0.005).toBe(true)
    const x = Math.round(surface.width * 0.73)
    const y = Math.round(surface.height * 0.39)
    await app.press("id:browser-surface", { position: { x, y } })
    const clicks = () => app.requests().filter((r) => r.url === endpoint + "/input" && r.method === "POST")
    await app.waitUntil(() => clicks().length > 0)
    expect(clicks().map((r) => JSON.parse(r.body!))).toEqual([
      {
        kind: "click",
        x: Math.floor((x * width) / surface.width),
        y: Math.floor((y * height) / surface.height),
        expected_epoch: 3,
      },
    ])
  })
}
test("web prompts retain the full default until edited and distinguish an explicit empty answer", async () => {
  const endpoint = api + "browser/sessions/one"
  const prompt = {
    dialog_id: "one",
    status: "pending",
    type: "prompt",
    message: "保留默认值",
    url: "https://example.org/private?q=hidden",
    default_value: "only the preview",
    default_value_truncated: true,
    page_epoch: 1,
    tab_id: "t",
  }
  const page = {
    url: "https://example.org/",
    page_epoch: 1,
    active_tab_id: "t",
    profile_mode: "clean",
    storage_shared: false,
  }
  const replies: { text?: string }[] = []
  const snapshot = () => ({
    body: { ...page, pending_dialog: replies.length > 1 ? null : { ...prompt, dialog_id: String(replies.length) } },
  })
  const app = await opened({
    [endpoint]: snapshot,
    ["PUT " + endpoint]: snapshot,
    [endpoint + "/frame?after=0&wait_ms=1500"]: { status: 204 },
    ["POST " + endpoint + "/dialog"]: (r) => {
      replies.push(JSON.parse(r.body!))
      return snapshot()
    },
  })
  await app.press("id:more-chat")
  await app.press("id:chat-menu-browser")
  await app.press("id:browser-clean")
  await app.waitFor("id:browser-dialog-input")
  expect(app.texts().some((v) => v.includes("q=hidden"))).toBe(false)
  await app.press("id:confirm")
  await app.waitUntil(() => replies.length === 1 && app.enabled("id:browser-dialog-input"))
  expect("text" in replies[0]).toBe(false)
  await app.clear("id:browser-dialog-input")
  await app.press("id:confirm")
  await app.waitUntil(() => replies.length === 2)
  expect(replies[1].text).toBe("")
})
test("a pending side question must be reconciled before an edit becomes a new send", async () => {
  const endpoint = session + "/side-chat"
  const app = await opened({
    [endpoint]: { body: { source_generation: "gen", side_chat: null } },
    ["POST " + endpoint + "/turns"]: { error: "offline" },
  })
  const question = "id:side-question"
  const action = "id:side-send"
  const review = "id:side-acknowledge"
  const count = () => app.requests().filter(r => r.method === "POST" && r.url === endpoint + "/turns").length
  await app.press("id:side-chat")
  await app.waitUntil(() => app.enabled(question))
  await app.type(question, "original")
  await app.waitUntil(() => app.enabled(action))
  await app.press(action)
  await app.waitUntil(() => count() === 1 && app.enabled(question))
  await app.clear(question)
  await app.press("id:close-panel")
  await app.press("id:side-chat")
  await app.waitUntil(() => app.enabled(question))
  await app.type(question, "draft after lost receipt")
  await app.waitUntil(() => app.enabled(action))
  await app.press(action)
  await app.waitUntil(() => app.enabled(question))
  expect(count()).toBe(1)
  await app.press(review)
  await app.press("id:cancel")
  expect(app.shows(review)).toBe(true)
  await app.press(review)
  await app.press("id:confirm")
  await app.waitFor(review, { state: "gone" })
  expect(app.value(question)).toBe("draft after lost receipt")
  expect(count()).toBe(1)
})

test("a pending side question survives a different message that has the same turn id", async () => {
  const endpoint = session + "/side-chat"
  let id = ""
  const app = await opened({
    [endpoint]: () => ({
      body: {
        source_generation: "gen",
        side_chat: id
          ? { id: "side", turns: [{ id, message: "not the question", answer: "unrelated answer", status: "completed" }] }
          : null,
      },
    }),
    ["POST " + endpoint + "/turns"]: req => {
      id = JSON.parse(req.body!).id
      return { error: "offline" }
    },
  })
  await app.press("id:side-chat")
  await app.waitUntil(() => app.enabled("id:side-question"))
  await app.type("id:side-question", "original")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitUntil(() => !!id && app.enabled("id:side-question"))
  await app.press("id:close-panel")
  await app.press("id:side-chat")
  await app.waitFor("text:unrelated answer")
  await app.waitUntil(() => app.enabled("id:side-question"))
  expect(app.value("id:side-question")).toBe("original")
  expect(app.shows("id:side-acknowledge")).toBe(true)
  expect(app.requests().filter(r => r.method === "POST").length).toBe(1)
})

test("a lost side-chat reply is reconciled on reopen and never sent twice", async () => {
  const endpoint = session + "/side-chat"
  let id = ""
  const app = await opened({
    [endpoint]: () => ({
      body: {
        source_generation: "gen",
        side_chat: id
          ? { id: "side", turns: [{ id, message: "one question", answer: "one receipt", status: "completed" }] }
          : null,
      },
    }),
    ["POST " + endpoint + "/turns"]: (r) => {
      id = JSON.parse(r.body!).id
      return { error: "offline" }
    },
  })
  await app.press("id:side-chat")
  await app.waitUntil(() => app.enabled("id:side-question"))
  await app.type("id:side-question", "one question")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitUntil(() => !!id)
  await app.press("id:close-panel")
  await app.press("id:side-chat")
  await app.waitFor("text:one receipt")
  expect(app.enabled("id:side-send")).toBe(false)
  const calls = app.requests().filter((r) => r.method === "POST" && r.url === endpoint + "/turns")
  expect(calls.length).toBe(1)
  expect(JSON.parse(calls[0].body!)).toEqual({
    id,
    message: "one question",
    source_generation: "gen",
    expected_chat_id: null,
    previous_turn_id: null,
  })
})
test("stopping a side chat reads back its state after an empty accepted response", async () => {
  const endpoint = session + "/side-chat"
  let stopped = false
  const app = await opened({
    [endpoint]: () => ({
      body: {
        source_generation: "gen",
        side_chat: {
          id: "side",
          turns: [{ id: "turn", message: "one question", answer: "", status: stopped ? "cancelled" : "running" }],
        },
      },
    }),
    ["POST " + endpoint + "/runs/turn/stop"]: () => {
      stopped = true
      return { status: 202 }
    },
  })
  await app.press("id:side-chat")
  await app.waitUntil(() => app.enabled("id:side-send"))
  await app.press("id:side-send")
  await app.waitFor("text:cancelled")
  expect(app.enabled("id:side-question")).toBe(true)
  expect(app.requests().filter((r) => r.method === "POST").length).toBe(1)
})
test("full text search uses the bootstrap feature and dismisses on selection", async () => {
  const app = await opened(
    {
      ["POST " + api + "sessions/content/search"]: {
        body: {
          matches: [
            { session_id: "one", message_id: "m", session_title: "原生界面设计", content_preview: "搜索命中的内容" },
          ],
        },
      },
    },
    ["sessions.content_search.v1"],
  )
  await app.press("id:open-palette")
  await app.type("id:command-query", "内容")
  await app.waitFor("id:found-m")
  await app.press("id:found-m")
  await app.waitUntil(() => !app.shows("id:command-query"))
  expect(app.requests().filter((r) => r.url.endsWith("/content/search")).length).toBe(1)
})
test("draft options recheck instructions on confirmation even when the skill ID remains callable", async () => {
  let prompt = "first"
  const app = await opened({
    [api + "skills?refresh=true"]: () => ({ body: { skills: [{ id: "local", name: "Local", prompt }] } }),
  }, [], "")
  await app.press("id:more-chat")
  await app.press("id:chat-menu-context")
  await app.waitFor("id:pick-skills-local")
  await app.press("id:pick-skills-local")
  prompt = "changed"
  await app.press("id:confirm")
  await app.waitFor("text:应用前核对失败，请点“技能”重新读取。")
  expect(app.shows("id:remove-skill-local")).toBe(false)
  expect(app.enabled("id:confirm")).toBe(false)
  await app.press("id:context-skills")
  await app.waitFor("id:pick-skills-local")
  expect(app.shows("text:技能  0")).toBe(true)
  expect(app.shows("text:部分技能已变更或不可用，已取消勾选。请核对后再应用。")).toBe(true)
  await app.press("id:pick-skills-local")
  await app.press("id:confirm")
  await app.waitFor("id:remove-skill-local")
  expect(app.requests().some((request) => request.method === "POST")).toBe(false)
})
test("draft options retain only unchanged picks when tools change and another skill disappears", async () => {
  let changed = false
  const app = await opened({
    [api + "skills?refresh=true"]: () => ({ body: { skills: [
      { id: "keep", name: "Keep", prompt: "first" },
      { id: "edit", name: "Edit", prompt: "second", tool_refs: changed ? ["write"] : ["read"] },
      ...(changed ? [] : [{ id: "lost", name: "Gone", prompt: "third" }]),
    ] } }),
  }, [], "")
  await app.press("id:more-chat")
  await app.press("id:chat-menu-context")
  await app.waitFor("id:pick-skills-lost")
  for (const id of ["keep", "edit", "lost"]) await app.press("id:pick-skills-" + id)
  expect(app.shows("text:技能  3")).toBe(true)
  changed = true
  await app.press("id:context-skills")
  await app.waitUntil(() => !app.shows("id:pick-skills-lost") && app.shows("id:pick-skills-keep"))
  expect(app.shows("text:技能  1")).toBe(true)
  await app.press("id:confirm")
  await app.waitFor("id:remove-skill-keep")
  expect(app.shows("id:remove-skill-edit")).toBe(false)
  expect(app.shows("id:remove-skill-lost")).toBe(false)
})
test("enabled skill and prompt choices stay on one draft across session changes", async () => {
  const app = await opened(
    {
      [api + "skills?refresh=true"]: {
        body: {
          skills: [
            { id: "local", name: "Local", description: "Same summary", prompt: "checked" },
            { id: "another", name: "Local", description: "Same summary", prompt: "different" },
            { id: "off", name: "Off", disabled: true },
          ],
        },
      },
      [api + "prompt-presets"]: {
        body: { prompts: [{ id: "p", name: "Preset", content: "short answer", is_default: false }] },
      },
      ["POST " + api + "chat"]: { body: { session_id: "one", status: "accepted" } },
    },
    [],
    "",
  )
  await app.press("id:more-chat")
  await app.press("id:chat-menu-context")
  await app.waitFor("id:pick-skills-local")
  expect(app.shows("id:pick-skills-off")).toBe(false)
  expect(app.shows("text:another")).toBe(true)
  expect(app.shows("text:local")).toBe(true)
  await app.press("id:pick-skills-local")
  await app.press("id:context-prompts")
  await app.waitFor("id:pick-prompts-p")
  await app.press("id:pick-prompts-p")
  await app.press("id:confirm")
  await app.waitFor("id:remove-prompt")
  await app.press("id:session-one")
  await app.waitUntil(() => !app.shows("id:remove-prompt"))
  expect(app.shows("id:remove-skill-local")).toBe(false)
  await app.press("id:new-chat")
  await app.waitFor("id:remove-skill-local")
  await app.type("id:message-input", "Send")
  await app.press("id:send")
  await app.waitUntil(() => app.requests().some((r) => r.url === api + "chat"))
  const body = JSON.parse(app.requests().find((r) => r.url === api + "chat")!.body!)
  expect(body.selected_skill_ids).toEqual(["local"])
  expect(body.system_prompt).toBe("short answer")
})
test("closing and reopening split retains a separate draft and inspector for the second session", async () => {
  const two = { ...snap, id: "two", title: "第二会话" }
  const app = await opened({
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [snap, two], total: 2 } },
    [api + "sessions/two"]: { headers: { etag: '"2"' }, body: { session: two } },
    [api + "history/two"]: {
      body: { session_id: "two", messages: [], total_message_count: 0, truncated: false, is_delta: false },
    },
  })
  await app.type("id:message-input", "只在主会话")
  await chooseSplit(app)
  await app.waitUntil(() => app.enabled("id:second-inspector"))
  await app.press("id:toggle-nav")
  await app.waitFor("id:navigation")
  await app.press("id:collapse")
  await app.waitUntil(() => !app.shows("id:navigation"))
  await app.press("id:second-inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:close-panel")
  await app.press("id:close-split")
  await app.waitUntil(() => !app.shows("id:second-pane"))
  expect(app.value("id:message-input")).toBe("只在主会话")
})

test("the inspector can edit or cancel either automation without losing the unsent message", async () => {
  const network = stub()
  const bootstrap = network[api + "bootstrap"] as { body: { server: { version?: string } } }
  bootstrap.body.server.version = "2026.12.14"
  network[session + "/loop"] = { body: { session_id: "one", loop: null } }
  const app = await opened(network)
  await app.type("id:message-input", "Draft for this conversation")
  await app.press("id:tasks")
  for (const kind of ["goal", "loop"]) {
    await app.waitUntil(() => app.enabled("id:inspector-" + kind))
    await app.press("id:inspector-" + kind)
    await app.waitFor("id:" + kind + "-text")
    await app.press("id:cancel")
  }
  await app.press("id:close-panel")
  expect(app.value("id:message-input")).toBe("Draft for this conversation")
})

test("a goal control cannot create a session or consume a photo draft", async () => {
  const app = await opened({}, [], "")
  await app.type("id:message-input", "/goal off")
  await app.press("id:send")
  await app.waitFor("text:请先打开会话，或在 /goal 后输入目标")
  await app.clear("id:message-input")
  await app.type("id:message-input", "/goal Describe this")
  await app.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await app.waitFor("id:photo-0")
  await app.press("id:send")
  await app.waitFor("text:运行命令前请移除图片、技能或提示词")
  expect(app.shows("id:photo-0")).toBe(true)
  expect(app.requests().some((r) => r.url === api + "chat")).toBe(false)
})
test("a mismatched message id preserves the exact draft and the idempotency key", async () => {
  const app = await opened(
    { ["POST " + api + "chat"]: { body: { session_id: "one", message_id: "other", status: "started" } } },
    [],
    "",
  )
  await app.type("id:message-input", "one draft")
  await app.press("id:send")
  await app.waitFor("text:无法确认消息归属")
  expect(app.value("id:message-input")).toBe("one draft")
  await app.press("id:send")
  await app.waitUntil(() => app.requests().filter((r) => r.url === api + "chat").length === 2)
  const writes = app.requests().filter((r) => r.url === api + "chat")
  expect(JSON.parse(writes[0].body!).message_id).toBe(JSON.parse(writes[1].body!).message_id)
})
test("password login verifies the returned cookie and drops the credential and all drafts on disconnect", async () => {
  const network = stub(),
    bootstrap = api + "bootstrap"
  network[bootstrap] = (r) => {
    const auth = new Headers(r.headers).get("cookie") === "bamboo_access_verified=opaque"
    return {
      body: {
        schema_version: 1,
        api: { canonical_base_path: "/api/v1" },
        server: { product: "bamboo" },
        auth: {
          policy: "credential_required",
          password_enabled: true,
          device_auth_enabled: false,
          verify_path: "/api/v1/bamboo/access/verify",
          request_state: auth ? "authenticated" : "required",
        },
      },
    }
  }
  network["POST " + api + "bamboo/access/verify"] = {
    headers: { "Set-Cookie": "bamboo_access_verified=opaque; Path=/; HttpOnly" },
    body: { success: true },
  }
  const app = await open("./App.tsx", { platform: "macos", width: 1180, height: 812, network })
  await app.press("id:open-connection")
  await app.clear("id:backend-url")
  await app.type("id:backend-url", base)
  await app.type("id:auth-value", "test-password")
  await app.press("id:connect")
  await app.waitFor("id:permission")
  await app.waitUntil(() => app.enabled("id:permission"))
  const req = app.requests().find((r) => r.url === api + "sessions?kind=root&limit=60&offset=0")
  expect(new Headers(req?.headers).get("cookie")).toBe("bamboo_access_verified=opaque")
  expect(app.texts().join("").includes("test-password")).toBe(false)
  await app.type("id:message-input", "private draft")
  await chooseSplit(app)
  await app.waitFor("id:second-pane")
  await app.waitUntil(() => app.enabled("id:second-inspector"))
  await app.press("id:more-chat")
  await app.press("id:chat-menu-settings")
  await app.type("id:settings-search", "system")
  await app.press("id:tab-system")
  await app.waitFor("id:disconnect")
  await app.press("id:disconnect")
  await app.press("id:confirm")
  await app.waitUntil(() => !app.shows("id:disconnect"))
  await app.press("id:settings-back")
  await app.waitFor("id:open-connection")
  expect(app.shows("id:second-pane")).toBe(false)
  expect(app.value("id:message-input")).toBe("")
})
test("remote authentication rejects a noncanonical verify endpoint before sending a secret", async () => {
  const host = "https://demo.example"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    network: {
      [host + "/api/v1/bootstrap"]: {
        body: {
          schema_version: 1,
          api: { canonical_base_path: "/api/v1" },
          server: { product: "bamboo" },
          auth: {
            policy: "credential_required",
            password_enabled: true,
            device_auth_enabled: false,
            verify_path: "/other",
            request_state: "required",
          },
        },
      },
    },
  })
  await pressWhenReady(app, "id:open-connection")
  await pressWhenReady(app, "id:connection-mode")
  await pressWhenReady(app, "role:option[远程 HTTPS]")
  await app.clear("id:backend-url")
  await app.type("id:backend-url", host)
  await app.type("id:auth-value", "test-only")
  await app.press("id:connect")
  await app.waitFor("text:该服务未启用密码验证")
  expect(app.requests().some((r) => r.method === "POST")).toBe(false)
})
test("reject browser frames from stale tabs or page epochs, and invalid addresses", async () => {
  const state = {
    page_epoch: 3,
    active_tab_id: "main",
    title: "",
    url: "https://example.test",
    viewport: { width: 320, height: 240 },
    frame_seq: 6,
    can_go_back: false,
    can_go_forward: false,
  }
  const frame = (epoch = "3", tab = "main", seq = "6") =>
    new Response(new Uint8Array([255, 216, 255, 217]), {
      headers: {
        "X-Viewport-Width": "320",
        "X-Viewport-Height": "240",
        "X-Frame-Seq": seq,
        "X-Page-Epoch": epoch,
        "X-Tab-Id": tab,
        "content-type": "image/jpeg",
      },
    })
  const resized = frame()
  resized.headers.set("X-Viewport-Width", "490")
  for (const response of [frame("2"), frame("3", "other"), frame("3", "main", "4"), resized]) {
    let failed = false
    try {
      await browserFrame(response, state, 4)
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
  }
  expect((await browserFrame(frame(), state, 4))?.seq).toBe(6)
  for (const target of ["file:///tmp/demo", "https://name@test.example"]) {
    let failed = false
    try {
      webAddress(target)
    } catch {
      failed = true
    }
    expect(failed).toBe(true)
  }
})
test("workflow confirmation discloses arguments, removed steps and budget differences", () => {
  const step = { id: "verify", type: "tool", tool: "shell" }
  const review = reviewProposal({
    decision: "draft",
    project_id: "project",
    description: "new",
    definition: { id: "demo", revision: 2, budget: 22, steps: [{ ...step, args: { task: "new target" } }] },
    base: {
      definition: {
        id: "demo",
        revision: 1,
        budget: 11,
        steps: [
          { ...step, args: { task: "old target" } },
          { id: "cleanup", type: "tool" },
        ],
      },
      description: "old",
      content_digest: "prev",
      skill_digest: "skill",
    },
  })
  for (const key of [
    "修改步骤  verify",
    "删除步骤  cleanup",
    "old target",
    "new target",
    '"budget": 11',
    '"budget": 22',
  ])
    expect(review.includes(key)).toBe(true)
})

const created = "2026-12-19T05:06:07.123456789Z"
const updated = "2026-12-19T05:07:00.123456789+00:00"
const orchestration = session + "/orchestration"
const resume = session + "/goal/resume"
const history = api + "history/one"
const objective = "验证交付结果"
const review = {
  session_id: "one",
  created_at: created,
  observed_at: "2026-12-19T05:08:00.123456789Z",
  delivery_status: "completed_with_open_loops",
  goal_delivery_v1: { checkpoint_status: "complete", needs_reverification: true },
  guardian_review_v1: {
    phase: "reviewed",
    last_verdict: "approved",
    last_finding_count: 0,
    findings: ["private-review"],
  },
  next_action: "private-review",
}
const verified = {
  ...review,
  delivery_status: "verified",
  goal_delivery_v1: { checkpoint_status: "complete", needs_reverification: false },
  guardian_review_v1: { ...review.guardian_review_v1, last_verdict: "rejected", last_finding_count: 2 },
}
test("Goal review reads only compatible, session-bound delivery and public review fields", () => {
  const summary = (row: unknown) => goalReview("one", created, row, updated)
  expect(summary(review)).toEqual({
    needsReverification: true,
    observedAt: review.observed_at,
    guardian: { verdict: "approved", findingCount: 0 },
  })
  for (const data of [
    { ...review, session_id: "two" },
    { ...review, created_at: "2026-12-19T05:06:07.123456790Z" },
  ])
    expect(() => summary(data)).toThrow()
  for (const delivery of [null, {}, { checkpoint_status: "complete", needs_reverification: "true" }])
    expect(summary({ ...review, goal_delivery_v1: delivery })).toEqual({
      guardian: { verdict: "approved", findingCount: 0 },
    })
  for (const invalid of [
    { last_verdict: "private-review", last_finding_count: 0 },
    { last_verdict: "approved", last_finding_count: -1 },
    { last_verdict: "rejected", last_finding_count: 1.5 },
  ])
    expect(summary({ ...review, guardian_review_v1: invalid })).toEqual({
      needsReverification: true,
      observedAt: review.observed_at,
    })
  expect(summary({ ...review, delivery_status: "verified" }).needsReverification).toBe(undefined)
})
test("Goal review retains nanosecond precision across the two Bamboo timestamp formats", () => {
  const compare = (observed_at: string) =>
    goalReview("one", created, { ...review, observed_at }, updated).needsReverification
  expect(compare("2026-12-19T05:07:00.123456788Z")).toBe(undefined)
  expect(compare("2026-12-19T05:07:00.123456789Z")).toBe(true)
  for (const invalid of ["2030", "2030-02-30T00:00:00Z", "2030-01-01T00:00:00", "2030-01-01T24:00:00Z"]) {
    expect(compare(invalid)).toBe(undefined)
    expect(goalReview("one", created, review, invalid).needsReverification).toBe(undefined)
  }
})
function goalScenario() {
  const config = { goal: objective, enabled: true, auto_continue_enabled: true }
  const current = {
    session: {
      ...snap,
      created_at: created,
      has_pending_approval: false,
      plan_mode: undefined as { status: string } | undefined,
      gold_config: { ...config },
    },
    etag: '"18446744073709551615"' as string | undefined,
    resumeStatus: 200,
    goal: { objective, status: "complete", continuation_count: 1, created_at: created, updated_at: updated },
    config,
    status: review as typeof review | undefined,
    action: "resume",
  }
  return {
    current,
    start: () =>
      openSession({
        [session]: () => ({
          headers: current.etag ? { etag: current.etag } : undefined,
          body: { session: current.session },
        }),
        [history]: () => ({
          body: { session_id: "one", messages: [], gold_config: current.config, goal_state: current.goal },
        }),
        [orchestration]: () => (current.status ? { body: current.status } : { status: 404 }),
        ["POST " + resume]: () => ({
          status: current.resumeStatus,
          body: {
            session_id: "one",
            status: "accepted",
            goal_command: { action: current.action, should_execute: false },
          },
        }),
      }),
  }
}

function goalWrites(app: App) {
  return app
    .requests()
    .filter((r) => r.method !== "GET")
    .map((r) => r.url)
}

test("Goal review shows a complete checkpoint and independent Guardian result before an explicit button press", async () => {
  const { start, current } = goalScenario()
  const app = await start()
  await app.waitFor("text:目标 · 已完成")
  await app.waitFor("id:goal-resume")
  expect(app.shows("text:重新验证目标")).toBe(true)
  expect(app.shows("text:交付证据 · 需要重新验证")).toBe(true)
  expect(app.shows("text:Guardian 最近评审 · 通过 · 0 个问题")).toBe(true)
  expect(app.texts().join("").includes("private-review")).toBe(false)
  await app.press("id:goal-resume")
  await app.waitFor("id:confirm")
  await app.press("id:cancel")
  expect(goalWrites(app)).toEqual([])
  await app.press("id:goal-resume")
  await app.waitFor("id:confirm")
  current.status = { ...review, guardian_review_v1: verified.guardian_review_v1 }
  const cursor = app.requests().length
  await app.press("id:confirm")
  await app.waitUntil(() => app.requests().some((r) => r.method === "POST"))
  const after = app.requests().slice(cursor)
  const writes = after.filter((r) => r.method !== "GET")
  expect(writes.map((r) => r.url)).toEqual([resume])
  expect(writes[0].body == null).toBe(true)
  expect(new Headers(writes[0].headers).get("if-match")).toBe(current.etag)
  const checks = after.slice(
    0,
    after.findIndex((r) => r.method === "POST"),
  )
  for (const url of [session, history, orchestration])
    expect(checks.some((r) => r.url === url && new Headers(r.headers).get("cache-control") === "no-cache")).toBe(true)
})

test("Goal review routes /goal resume through one confirmation and one dedicated request", async () => {
  const app = await goalScenario().start()
  await app.waitFor("text:目标 · 已完成")
  await app.type("id:message-input", "/goal resume")
  await app.keyboard.press("enter")
  await app.waitFor("id:confirm")
  await app.keyboard.press("enter")
  expect(goalWrites(app)).toEqual([])
  expect(app.value("id:message-input")).toBe("/goal resume")
  if (!app.shows("id:confirm")) await app.submit("id:message-input")
  await app.waitFor("id:confirm")
  expect(app.count("id:confirm")).toBe(1)
  await app.press("id:confirm")
  await app.waitUntil(() => app.value("id:message-input") === "")
  expect(goalWrites(app)).toEqual([resume])
})

test("Goal review keeps valid delivery closed despite a rejected Guardian verdict", async () => {
  const { start, current } = goalScenario()
  current.status = verified
  const app = await start()
  await app.waitFor("text:目标 · 已完成")
  expect(app.shows("id:goal-resume")).toBe(false)
  await app.type("id:message-input", "/goal resume")
  await app.keyboard.press("enter")
  await app.waitFor("text:当前目标没有可恢复的检查点。")
  expect(app.shows("text:交付证据 · 无需重新验证")).toBe(true)
  expect(app.shows("text:Guardian 最近评审 · 未通过 · 2 个问题")).toBe(true)
  expect(app.shows("id:confirm")).toBe(false)
  expect(goalWrites(app)).toEqual([])
})

test("Goal review refreshes delivery on /goal status even when history did not change", async () => {
  const { start, current } = goalScenario()
  current.status = verified
  const app = await start()
  await app.waitFor("text:交付证据 · 无需重新验证")
  current.status = review
  await app.type("id:message-input", "/goal status")
  await app.keyboard.press("enter")
  await app.waitFor("id:modal >> text:交付证据 · 需要重新验证")
  await app.press("id:cancel")
  await app.waitFor("id:goal-resume")
  expect(goalWrites(app)).toEqual([])
})

test("Goal review shows a Guardian decision without a Goal and exposes no private findings", async () => {
  const app = await opened({
    [session]: { headers: { etag: '"2"' }, body: { session: { ...snap, created_at: created } } },
    [orchestration]: { body: { ...verified, goal_delivery_v1: undefined } },
  })
  await app.waitFor("text:Guardian 最近评审 · 未通过 · 2 个问题")
  expect(app.texts().join("").includes("private-review")).toBe(false)
  expect(app.shows("id:goal-resume")).toBe(false)
})

type GoalChange = (state: ReturnType<typeof goalScenario>["current"]) => void
const duringConfirmation: Record<string, GoalChange> = {
  verified: (state) => (state.status = verified),
  missing: (state) => (state.status = undefined),
  "older observation": (state) => (state.status = { ...review, observed_at: "2026-12-19T05:06:30Z" }),
  "older than confirmation by one nanosecond": (state) =>
    (state.status = { ...review, observed_at: "2026-12-19T05:08:00.123456788Z" }),
  "other session": (state) => (state.status = { ...review, session_id: "two" }),
  recreated: (state) => (state.session.created_at = "2026-12-19T05:12:00Z"),
  "new birth": (state) => (state.session.root_mode_birth_token = "42".repeat(32)),
  "new checkpoint": (state) => (state.goal.updated_at = "2026-12-19T05:07:01Z"),
  "new goal": (state) => (state.goal.objective = state.config.goal = "新的目标"),
  "final session objective": (state) => (state.session.gold_config.goal = "新的目标"),
  "final session disabled": (state) => (state.session.gold_config.enabled = false),
  "final session manual": (state) => (state.session.gold_config.auto_continue_enabled = false),
  "final session revision changed": (state) => (state.etag = '"18446744073709551614"'),
  "final session revision missing": (state) => (state.etag = undefined),
  "final session revision weak": (state) => (state.etag = 'W/"2"'),
  approval: (state) => (state.session.has_pending_approval = true),
  "pending question": (state) => (state.session.has_pending_question = true),
  "pending plan": (state) => (state.session.plan_mode = { status: "awaiting_approval" }),
  running: (state) => (state.session.is_running = true),
  "execution revoked": (state) => (state.session.execution_compatibility = { execution_allowed: false }),
}
for (const [change, apply] of Object.entries(duringConfirmation))
  test("Goal review refuses a mid-dialog change: " + change, async () => {
    const { start, current } = goalScenario()
    const app = await start()
    await app.waitFor("id:goal-resume")
    await app.type("id:message-input", "/goal resume")
    await app.keyboard.press("enter")
    await app.waitFor("id:confirm")
    apply(current)
    const cursor = app.requests().length
    await app.press("id:confirm")
    await app.waitUntil(() => app.enabled("id:message-input"))
    const checks = app.requests().slice(cursor)
    expect(checks.some((r) => r.url === orchestration)).toBe(true)
    expect(goalWrites(app)).toEqual([])
    // The editor unlocks before the session refresh completes. Both a new
    // creation time and a new birth token identify a replacement session.
    if (change === "new birth" || change === "recreated") {
      await app.waitFor("id:copy-detached")
      expect(app.value("id:message-input")).toBe("")
      expect(app.enabled("id:send")).toBe(false)
      await app.press("id:copy-detached")
      await app.waitUntil(() => app.clipboard() === "/goal resume")
      await app.press("id:drop-detached")
      await app.waitUntil(() => !app.shows("id:copy-detached"))
      expect(goalWrites(app)).toEqual([])
    } else expect(app.value("id:message-input")).toBe("/goal resume")
  })

const unavailable: Record<string, GoalChange> = {
  missing: duringConfirmation.missing,
  "no strong session revision": (state) => (state.etag = 'W/"2"'),
  incompatible: (state) =>
    (state.status = { ...review, goal_delivery_v1: { ...review.goal_delivery_v1, checkpoint_status: "active" } }),
  manual: (state) => (state.config.auto_continue_enabled = false),
  paused: (state) => (state.config.enabled = false),
  waiting: (state) => (state.goal.status = "need_input"),
}
for (const [input, apply] of Object.entries(unavailable))
  test("Goal review never resumes with " + input + " evidence or settings", async () => {
    const { start, current } = goalScenario()
    apply(current)
    const app = await start()
    await app.waitFor("id:goal-edit")
    await app.type("id:message-input", "/goal resume")
    await app.keyboard.press("enter")
    await app.waitFor("text:当前目标没有可恢复的检查点。")
    expect(app.shows("id:goal-resume") || app.shows("id:confirm")).toBe(false)
    expect(goalWrites(app)).toEqual([])
  })

test("Goal review treats a status-only reply as a no-op and never starts an extra turn", async () => {
  const { start, current } = goalScenario()
  current.action = "status"
  const app = await start()
  await app.waitFor("id:goal-resume")
  await app.press("id:goal-resume")
  await app.press("id:confirm")
  await app.waitFor("text:交付证据已更新，无需继续运行。")
  expect(goalWrites(app)).toEqual([resume])
})

test("Goal review does not retry a rejected If-Match or discard the explicit command", async () => {
  const { start, current } = goalScenario()
  current.resumeStatus = 412
  const app = await start()
  await app.waitFor("id:goal-resume")
  await app.type("id:message-input", "/goal resume")
  await app.keyboard.press("enter")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:操作未确认，请核对最新状态后再试。")
  expect(goalWrites(app)).toEqual([resume])
  expect(app.value("id:message-input")).toBe("/goal resume")
  const write = app.requests().find((r) => r.method === "POST")!
  expect(new Headers(write.headers).get("if-match")).toBe(current.etag)
})

for (const status of ["active", "blocked", "budget_limited"])
  test("Goal review preserves ordinary recovery without orchestration support: " + status, async () => {
    const { start, current } = goalScenario()
    current.goal.status = status
    current.status = undefined
    if (status === "blocked") current.etag = undefined
    const app = await start()
    await app.waitFor("text:继续执行目标")
    await app.press("id:goal-resume")
    await app.press("id:confirm")
    await app.waitUntil(() => app.requests().some((r) => r.method === "POST"))
    expect(goalWrites(app)).toEqual([resume])
    const write = app.requests().find((r) => r.method === "POST")!
    expect(new Headers(write.headers).get("if-match")).toBe(current.etag ?? null)
  })

test("restore scoped dock, revoke Work and persist maximized and closed tools", async () => {
  const key = JSON.stringify(["lotus.workbench.v1", false, base, "one"])
  const saved = { active: "work", tabs: ["details", "tasks", "work"], expanded: true, open: true }
  const network = stub()
  network[api + "task/one"] = {
    body: { session_id: "one", items: [{ id: "test", description: "Verify restore", status: "pending" }] },
  }
  const start = (storage: Record<string, string>) =>
    open("./App.tsx", {
      platform: "macos",
      width: 1440,
      height: 940,
      storage: { "lotus.backend": base, ["lotus.session." + base]: "one", ...storage },
      network,
    })
  const app = await start({
    [key]: JSON.stringify(saved),
    "lotus.layout.v1": JSON.stringify({ left: 235, right: 525, collapsed: false }),
  })
  await app.waitFor("id:open-tools-tasks")
  await app.waitUntil(() => !app.shows("id:open-tools-work"))
  expect(app.layout("id:right-panel")!.width).toBe(1440)
  await app.press("id:maximize-panel")
  await app.waitUntil(() => app.layout("id:right-panel")?.width === 525)
  await app.press("id:open-tools-close-tasks")
  await app.waitUntil(() => JSON.parse(app.storage()[key]).tabs.length === 1)
  expect(JSON.parse(app.storage()[key])).toEqual({ tabs: ["details"], active: "details", open: true, expanded: false })
  const again = await start(app.storage())
  await again.waitFor("id:show-task-graph")
  await again.press("id:close-panel")
  await again.waitUntil(() => !JSON.parse(again.storage()[key]).open)
})

test("browser reads DOM again only for the same epoch and active tab", async () => {
  const endpoint = api + "browser/sessions/one"
  const page = {
    page_epoch: 3,
    active_tab_id: "web",
    title: "Report",
    url: "https://example.org/",
    tabs: [],
    frame_seq: 0,
    viewport: { width: 640, height: 320 },
    profile_mode: "clean",
    storage_shared: false,
  }
  let epoch = 3
  const app = await opened({
    ["PUT " + endpoint]: { body: page },
    [endpoint]: () => ({ body: { ...page, page_epoch: epoch } }),
    [endpoint + "/frame?after=0&wait_ms=1500"]: { status: 204 },
    [endpoint + "/dom"]: () => ({ body: { ...page, snapshot: epoch === 3 ? "Current snapshot" : "Stale snapshot" } }),
  })
  await app.press("id:more-chat")
  await app.press("id:chat-menu-browser")
  await app.press("id:browser-clean")
  await app.waitFor("id:browser-more")
  await app.press("id:browser-more")
  await app.waitUntil(() => app.enabled("id:browser-dom"))
  await app.press("id:browser-dom")
  await app.waitFor("text:Current snapshot")
  await app.press("id:close-dom")
  epoch = 4
  await app.press("id:browser-more")
  await app.press("id:browser-dom")
  await app.waitUntil(
    () => app.requests().filter((r) => r.url === endpoint + "/dom").length === 2 && app.enabled("id:browser-reload"),
  )
  expect(app.texts().join().includes("Stale snapshot")).toBe(false)
})

test("an idle first browser frame is checked once and fitting the host is an explicit action", async () => {
  const endpoint = api + "browser/sessions/one"
  const response = {
    body: {
      title: "Gallery",
      url: "https://example.test/",
      active_tab_id: "main",
      page_epoch: 17,
      frame_seq: 1,
      viewport: { width: 1000, height: 720 },
      profile_mode: "clean",
      storage_shared: false,
    },
  }
  const app = await opened({
    ["PUT " + endpoint]: response,
    [endpoint]: response,
    [endpoint + "/frame?after=0&wait_ms=1500"]: {
      headers: {
        "content-type": "image/jpeg",
        "X-Viewport-Width": "1000",
        "X-Viewport-Height": "720",
        "X-Frame-Seq": "1",
        "X-Page-Epoch": "17",
        "X-Tab-Id": "main",
      },
      body: "frame",
    },
    [endpoint + "/frame?after=1&wait_ms=1500"]: { status: 204 },
    [endpoint + "/screenshot"]: { status: 403 },
    ["POST " + endpoint + "/viewport"]: response,
  })
  const count = (suffix: string) => app.requests().filter((r) => r.url === endpoint + suffix)
  await app.press("id:more-chat")
  await app.press("id:chat-menu-browser")
  await app.press("id:browser-clean")
  await app.waitFor("id:browser-frame")
  await app.waitUntil(() => count("/screenshot").length === 1)
  await app.wait(700)
  expect(count("/screenshot").length).toBe(1)
  expect(count("/viewport").length).toBe(0)
  expect(app.shows("id:browser-frame")).toBe(true)
  await app.press("id:browser-more")
  await app.waitUntil(() => app.enabled("id:browser-fit"))
  await app.press("id:browser-fit")
  await app.waitUntil(() => count("/viewport").length === 1)
  const request = JSON.parse(count("/viewport")[0].body!)
  expect(request.expected_epoch).toBe(17)
  expect(request.width >= 320 && request.width <= 1200 && request.height >= 240 && request.height <= 1000).toBe(true)
  expect(request.device_scale_factor).toBe(undefined)
})

test("browser unavailable uses the HTTP status independently of the locale and hides diagnostics", async () => {
  const endpoint = api + "browser/sessions/one"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: {
      "lotus.backend": base,
      ["lotus.session." + base]: "one",
      "lotus.preferences.v1": JSON.stringify({ locale: "fr-FR" }),
    },
    network: {
      ...stub(),
      ["PUT " + endpoint]: { status: 503, body: { error: { message: "private-note-from-the-service" } } },
    },
  })
  await app.waitFor("id:permission")
  await app.press("id:more-chat")
  await app.press("id:chat-menu-browser")
  await app.waitFor("text:Navigation isolée")
  await app.press("id:browser-clean")
  await app.waitFor(
    "text:Le service de navigation de Bamboo est indisponible. Vérifiez le navigateur sur l’hôte et réessayez.",
  )
  expect(app.texts().join("").includes("private-note-from-the-service")).toBe(false)
  expect(app.requests().filter((r) => r.url.startsWith(endpoint)).length).toBe(1)
})

test("Hindi sessions still recover projected history on a legacy 404", async () => {
  const projection = session + "/history?projection=messages"
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: {
      "lotus.backend": base,
      ["lotus.session." + base]: "one",
      "lotus.preferences.v1": JSON.stringify({ locale: "hi-IN" }),
    },
    network: {
      ...stub(),
      [api + "history/one"]: { status: 404, delay: 100 },
      [projection]: {
        body: {
          session_id: "one",
          projection: "messages",
          is_delta: false,
          total_message_count: 1,
          truncated: false,
          messages: [
            { id: "reply", role: "assistant", content: "Recovered history", created_at: "2026-12-19T03:00:00Z" },
          ],
        },
      },
    },
  })
  await app.waitFor("text:Recovered history")
  expect(app.requests().filter((r) => r.url === projection).length).toBe(1)
  expect(app.requests().filter((r) => r.method !== "GET").length).toBe(0)
})

test("only the host can resize its attached native browser view", async () => {
  const endpoint = api + "browser/sessions/one"
  const response = {
    body: {
      title: "Host view",
      url: "https://example.test/",
      active_tab_id: "main",
      page_epoch: 17,
      frame_seq: 1,
      native_view_id: "local",
      viewport: { width: 1000, height: 720 },
      profile_mode: "clean",
      storage_shared: false,
    },
  }
  const app = await opened({
    ["PUT " + endpoint]: response,
    [endpoint]: response,
    [endpoint + "/frame?after=0&wait_ms=1500"]: {
      headers: {
        "content-type": "image/jpeg",
        "X-Viewport-Width": "1000",
        "X-Viewport-Height": "720",
        "X-Frame-Seq": "1",
        "X-Page-Epoch": "17",
        "X-Tab-Id": "main",
      },
      body: "frame",
    },
    [endpoint + "/frame?after=1&wait_ms=1500"]: { status: 204 },
  })
  await app.press("id:more-chat")
  await app.press("id:chat-menu-browser")
  await app.press("id:browser-clean")
  await app.waitFor("id:browser-frame")
  await app.press("id:browser-more")
  await app.waitFor("id:browser-fit")
  expect(app.enabled("id:browser-fit")).toBe(false)
  expect(app.requests().some((r) => r.url === endpoint + "/viewport")).toBe(false)
})

test("a narrow browser keeps real tabs separate from the workbench and reattaches without reopening", async () => {
  const endpoint = api + "browser/sessions/one"
  const key = JSON.stringify(["lotus.workbench.v1", false, base, "one"])
  const blank = { tab_id: "blank", url: "about:blank", title: "", active: false }
  const site = {
    tab_id: "site",
    url: "https://example.test/very/long/address",
    title: "An example title ".repeat(6),
    active: true,
  }
  let page = {
    active_tab_id: site.tab_id,
    url: site.url,
    title: site.title,
    tabs: [blank, site],
    page_epoch: 3,
    frame_seq: 0,
    viewport: { width: 360, height: 720 },
    profile_mode: "clean",
    storage_shared: false,
    can_go_back: true,
    can_go_forward: false,
  }
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: {
      "lotus.backend": base,
      ["lotus.session." + base]: "one",
      "lotus.layout.v1": JSON.stringify({ right: 340 }),
      [key]: JSON.stringify({ active: "browser", tabs: ["details", "files", "browser"], expanded: false, open: true }),
    },
    network: {
      ...stub(),
      ["PUT " + endpoint]: { body: page },
      ["DELETE " + endpoint]: { status: 204 },
      [endpoint]: () => ({ body: page }),
      [endpoint + "/frame?after=0&wait_ms=1500"]: { status: 204 },
      ["POST " + endpoint + "/tabs/activate"]: () => {
        page = {
          ...page,
          active_tab_id: blank.tab_id,
          url: blank.url,
          title: "",
          page_epoch: 4,
          tabs: [
            { ...blank, active: true },
            { ...site, active: false },
          ],
        }
        return { body: page }
      },
    },
  })
  await app.waitFor("id:browser-clean")
  expect(app.shows("id:workbench-tab")).toBe(true)
  expect(app.shows("id:close-panel")).toBe(true)
  expect(app.requests().filter((r) => r.url.startsWith(endpoint)).length).toBe(0)
  await app.press("id:browser-clean")
  await app.waitFor("id:browser-url")
  const panel = app.layout("id:right-panel")!
  expect(panel.width).toBe(340)
  for (const id of [
    "workbench-tab",
    "new-web-tab",
    "maximize-panel",
    "close-panel",
    "browser-back",
    "browser-forward",
    "browser-reload",
    "browser-url",
    "browser-go",
    "browser-profile",
    "browser-more",
  ]) {
    const item = app.layout("id:" + id)!
    expect(
      item.width > 0 &&
        !item.hidden &&
        !item.clipped &&
        item.x >= panel.x &&
        item.x + item.width <= panel.x + panel.width,
    ).toBe(true)
  }
  expect(app.layout("id:browser-url")!.width >= 80).toBe(true)
  expect(app.shows("id:web-tab-blank")).toBe(true)
  await app.press("id:workbench-tab")
  await app.waitFor("id:open-tools-close-files")
  await app.drag("id:open-tools-files", "id:open-tools-browser")
  await app.waitUntil(() => JSON.parse(app.storage()[key]).tabs[2] === "files")
  // On AppKit the NSH 0.11.1 test driver can shift a synthetic popover
  // click right and up near a screen edge. Aim inside this 32 pt button.
  // TabClose also exercises the default center press in a compact popup.
  const closeFiles = "id:open-tools-close-files"
  const button = app.layout(closeFiles)!
  expect(button.hidden || button.clipped).toBe(false)
  expect([button.width, button.height]).toEqual([32, 32])
  await app.press(closeFiles, { position: { x: 8, y: 24 } })
  await app.waitUntil(() => JSON.parse(app.storage()[key]).tabs.length === 2)
  expect(JSON.parse(app.storage()[key]).tabs).toEqual(["details", "browser"])
  expect(app.shows("id:workbench-options-files")).toBe(true)
  await app.press("id:open-tools-details")
  await app.waitFor("id:open-tools-browser")
  await app.press("id:open-tools-browser")
  await app.waitFor("id:browser-url")
  expect(app.value("id:browser-url")).toBe(site.url)
  await app.press("id:maximize-panel")
  await app.waitUntil(() => app.layout("id:right-panel")?.width === 1180 && app.shows("id:web-tab-blank"))
  await app.type("id:browser-url", "unsent draft")
  await app.press("id:web-tab-blank")
  await app.waitUntil(() => app.value("id:browser-url") === blank.url)
  expect(JSON.parse(app.requests().find((r) => r.url === endpoint + "/tabs/activate")!.body!)).toEqual({
    tab_id: blank.tab_id,
    expected_epoch: 3,
  })
  await app.press("id:maximize-panel")
  await app.waitUntil(() => app.layout("id:right-panel")?.width === 340 && app.value("id:browser-url") === blank.url)
  expect(app.requests().filter((r) => r.url === endpoint && r.method === "PUT").length).toBe(1)
  await app.press("id:browser-more")
  await app.waitFor("id:browser-screenshot")
  await app.press("id:browser-close")
  await app.waitFor("id:cancel")
  await app.press("id:cancel")
  expect(app.requests().some((r) => r.method === "DELETE")).toBe(false)
  await app.press("id:browser-more")
  await app.press("id:browser-close")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:browser-clean")
  expect(app.requests().filter((r) => r.url === endpoint && r.method === "DELETE").length).toBe(1)
  expect(app.shows("id:browser-url")).toBe(false)
})

test("the managed browser positions its editor, handles keyboard and clipboard edits, and fits once per size", async () => {
  const endpoint = "http://127.0.0.1:49562/api/v1/browser/sessions/one"
  const response = {
    body: {
      title: "Gallery",
      url: "https://example.test/",
      active_tab_id: "main",
      page_epoch: 17,
      frame_seq: 1,
      text_caret: { x: 250, y: 360, height: 30 },
      viewport: { width: 1000, height: 720 },
      profile_mode: "clean",
      storage_shared: false,
    },
  }
  const app = await open("./ManagedBrowserFixture.tsx", {
    // The platform-neutral runner exposes raw keyboard events on Linux.
    platform: "linux",
    clipboard: "initial",
    width: 480,
    height: 940,
    network: {
      ["PUT " + endpoint]: response,
      ["POST " + endpoint + "/input"]: response,
      [endpoint]: response,
      [endpoint + "/frame?after=0&wait_ms=1500"]: {
        headers: {
          "content-type": "image/jpeg",
          "X-Viewport-Width": "1000",
          "X-Viewport-Height": "720",
          "X-Frame-Seq": "1",
          "X-Page-Epoch": "17",
          "X-Tab-Id": "main",
        },
        body: "frame",
      },
      [endpoint + "/frame?after=1&wait_ms=1500"]: { status: 204 },
      [endpoint + "/screenshot"]: { status: 403 },
      // Even if the engine keeps its old size, a reply must not start a retry loop.
      ["POST " + endpoint + "/viewport"]: response,
    },
  })
  await app.press("id:browser-clean")
  await app.waitFor("id:browser-frame")
  const sizes = () => app.requests().filter((r) => r.url === endpoint + "/viewport")
  await app.waitUntil(() => sizes().length > 0, { timeout: 2500 })
  const box = app.layout("id:browser-viewport")!
  expect(JSON.parse(sizes()[0].body!)).toEqual({ expected_epoch: 17, width: box.width, height: box.height })
  await app.wait(700)
  expect(sizes().length).toBe(1)
  const surface = app.layout("id:browser-surface")!
  const anchor = app.layout("id:browser-surface-ime")!
  expect(Math.abs(anchor.x - surface.x - surface.width / 4) < 2).toBe(true)
  expect(Math.abs(anchor.y - surface.y - surface.height / 2) < 2).toBe(true)
  await app.press("id:resize")
  await app.wait(450)
  expect(app.layout("id:browser-viewport")!.height).toBeLessThan(box.height)
  await app.waitUntil(() => sizes().length === 2)
  expect(JSON.parse(sizes()[1].body!).height).toBe(app.layout("id:browser-viewport")!.height)
  const edits = () => app.requests().filter((r) => r.url === endpoint + "/input").map((r) => JSON.parse(r.body!))
  await app.type("id:browser-url", "draft")
  await app.press("id:browser-surface")
  for (const key of ["tab", "a", "b", "left", "backspace", "meta+a", "meta+c", "meta+v", "enter"]) {
    await app.keyboard.press(key)
  }
  await app.waitUntil(() => edits().length >= 9)
  expect(app.clipboard()).toBe("中文 Lotus")
  expect(edits().slice(1)).toEqual([
    { kind: "key", key: "Tab", expected_epoch: 17 },
    { kind: "type", text: "a", expected_epoch: 17 },
    { kind: "type", text: "b", expected_epoch: 17 },
    { kind: "key", key: "ArrowLeft", expected_epoch: 17 },
    { kind: "key", key: "Backspace", expected_epoch: 17 },
    { kind: "key", key: "Meta+a", expected_epoch: 17 },
    { kind: "type", text: "中文 Lotus", expected_epoch: 17 },
    { kind: "key", key: "Enter", expected_epoch: 17 },
  ])
  // Leaving the page during the second (delayed) copy cancels it.
  await app.keyboard.press("meta+c")
  await app.type("id:browser-url", "x")
  await app.wait(550)
  expect(app.clipboard()).toBe("中文 Lotus")
})
