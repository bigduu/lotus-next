import { test, open, expect, type OpenOptions } from "nsh/test"
import { boundId, operationId, settledEpoch } from "./RootMode"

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

async function opened(routes: ReturnType<typeof stub> = {}, caps: string[] = [], selected = "one") {
  const network = stub()
  const initial = network[api + "bootstrap"] as { body: Record<string, unknown> }
  initial.body.capabilities = caps
  const app = await open("./App.tsx", {
    platform: "macos",
    width: 1180,
    height: 812,
    storage: { "lotus.backend": base, ["lotus.session." + base]: selected },
    network: { ...network, ...routes },
  })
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
test("enabled skill and prompt choices stay on one draft across session changes", async () => {
  const app = await opened(
    {
      [api + "skills?include_disabled=true&include_management=true&refresh=true"]: {
        body: {
          skills: [
            { id: "local", name: "Local" },
            { id: "off", name: "Off" },
          ],
        },
      },
      [api + "bamboo/config"]: { body: { skills: { disabled: ["off"] } } },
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
  await app.press("id:more-chat")
  await app.press("id:chat-menu-split")
  await app.waitUntil(() => app.enabled("id:second-inspector"))
  await app.press("id:second-inspector")
  await app.waitFor("id:workbench-tab")
  await app.press("id:close-panel")
  await app.press("id:close-split")
  await app.waitUntil(() => !app.shows("id:second-pane"))
  expect(app.value("id:message-input")).toBe("只在主会话")
})
