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
