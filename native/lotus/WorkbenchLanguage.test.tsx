import { expect, open, test } from "nsh/test"
import { shellShared } from "./locales/shellShared"
import { maskingShared } from "./locales/maskingShared"
import { workbenchShared } from "./locales/workbenchShared"
import { projectShared } from "./locales/projectShared"
import { zhCnTranslation } from "../../src/shared/i18n/resources/zh-CN"
import { enUsTranslation } from "../../src/shared/i18n/resources/en-US"

test("native supplements use distinct keys and retain every placeholder in both original dictionaries", () => {
  const labels = { ...shellShared, ...projectShared, ...workbenchShared, ...maskingShared }
  const expected = [shellShared, projectShared, workbenchShared, maskingShared].reduce(
    (count, sheet) => count + Object.keys(sheet).length,
    0,
  )
  expect(Object.keys(labels).length).toBe(expected)
  const slots = (value: string) => (value.match(/{{\w+}}/g) ?? []).sort()
  for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
    const base = zhCnTranslation.translation.ui[key]
    const english = enUsTranslation.translation.ui[key]
    expect(slots(english)).toEqual(slots(base))
    expect(labels[key].length).toBe(4)
    for (const value of labels[key]) {
      expect(!!value.trim()).toBe(true)
      expect(slots(value)).toEqual(slots(base))
    }
  }
})

const api = "http://127.0.0.1:19321/api/v1/"
const supervisor = "bamboo-default-supervisor"
const scope = {
  supervisor: { session_id: supervisor, incarnation_id: "11111111-1111-4111-8111-111111111111" },
  state_revision: 1,
  allowed_projects: ["project-a"],
}

test("the open Supervisor scope changes language without changing grants or requesting data", async () => {
  const app = await open("./InspectorFixture.tsx", {
    platform: "macos",
    width: 480,
    height: 860,
    network: {
      [api + "supervisor/default/scope"]: {
        body: {
          scope,
          code: "project_scope_configured",
          capabilities: { project_scope_v1: true, supervised_root_create_v1: true, project_scope_http_write_v1: true },
          owner_authorization: {
            kind: "existing_access",
            http_registration: false,
            code: null,
            required: true,
            available: true,
          },
        },
      },
      [api + "projects"]: { body: { projects: [{ id: "project-a", name: "Lab", status: "active" }] } },
      [api + "supervisor/default/sessions"]: {
        body: {
          scope,
          capabilities: { managed_sessions_http_v1: true },
          sessions: [
            {
              session_id: "demo",
              target_created_at: "2026-12-01T00:00:00Z",
              target_project_id: "project-a",
              kind: "root",
              enabled: true,
              authorized: true,
            },
          ],
        },
      },
    },
  })
  await app.press("id:supervisor")
  await app.press("id:inspector-supervisor")
  await app.waitFor("text:主会话 · Lab · 已授权")
  const count = app.requests().length
  for (const [title, link] of [
    ["Project scope", "Root session · Lab · Authorized"],
    ["專案範圍", "主對話 · Lab · 已授權"],
    ["プロジェクトの範囲", "メインセッション · Lab · 許可済み"],
    ["Périmètre des projets", "Session principale · Lab · Autorisée"],
    ["प्रोजेक्ट का दायरा", "मुख्य सत्र · Lab · अनुमति दी गई"],
    ["项目范围", "主会话 · Lab · 已授权"],
  ]) {
    await app.press("id:locale")
    await app.waitFor("text:" + title)
    await app.waitFor("text:" + link)
    expect(app.enabled("id:scope-drop-project-a")).toBe(true)
  }
  expect(app.requests().length).toBe(count)
  expect(app.requests().every((request) => request.method === "GET")).toBe(true)
})

test("an existing scope error also updates in place and never enables a write", async () => {
  const app = await open("./InspectorFixture.tsx", {
    platform: "macos",
    network: { [api + "supervisor/default/scope"]: { status: 403 } },
  })
  await app.press("id:supervisor")
  await app.press("id:inspector-supervisor")
  await app.waitFor("text:此连接无权访问，请重新连接。")
  await app.press("id:locale")
  await app.waitFor("text:Access denied. Reconnect to continue.")
  await app.press("id:locale")
  await app.waitFor("text:此連線無存取權，請重新連線。")
  expect(app.count("id:scope-add")).toBe(0)
  expect(app.requests().length).toBe(1)
})

test("workflow validation follows the language without changing a draft or expanding $ references", async () => {
  const api = "http://127.0.0.1:19372/api/v1/"
  const entry = {
    id: "read",
    revision: 7,
    source: "workspace",
    name: "Read file",
    description: "README",
    kind: "orchestration",
    winner: true,
    status: "valid",
    invocation_policy: { explicit: true },
    argument_schema: { type: "object", required: ["file$&path"] },
  }
  const app = await open("./WorkflowFixture.tsx", {
    platform: "macos",
    width: 620,
    height: 1040,
    storage: { "lotus.preferences.v1": JSON.stringify({ locale: "ja-JP" }) },
    network: {
      [api + "bamboo/workflow-catalog?orchestration_only=true&session_id=first"]: {
        body: { revision: 1, entries: [entry] },
      },
      [api + "sessions/first/workflow-runs"]: { body: [] },
    },
  })
  await app.waitFor("text:ワークフローを開始")
  await app.waitUntil(() => app.enabled("id:choose-workflow"))
  await app.press("id:choose-workflow")
  await app.press("role:option[Read file  ·  ワークスペース · r7]")
  await app.waitFor("id:workflow-args-error")
  expect(app.texts().join().includes("必須の引数 file$&path")).toBe(true)
  expect(app.enabled("id:start-workflow")).toBe(false)
  const draft = '{"hint":"未提交"}'
  await app.clear("id:workflow-args")
  await app.type("id:workflow-args", draft)
  const count = app.requests().length
  await app.press("id:workflow-language")
  await app.waitFor("text:Lancer un workflow")
  expect(app.texts().join().includes("Paramètre obligatoire file$&path manquant")).toBe(true)
  expect(app.enabled("id:start-workflow")).toBe(false)
  expect(app.value("id:workflow-args")).toBe(draft)
  expect(app.requests().length).toBe(count)
  expect(app.requests().every((request) => request.method === "GET")).toBe(true)
})
