import { expect, test, type App } from "nsh/test"
import { api, bootstrap, feature, goalSession, now, origin, preview, type Network } from "./ProjectGoalFixture"
import { supervisorId as id } from "./ProjectService"

const assistant = "supervisor.personal_ledger.v1"
const all = [assistant, "ledger.todos.v1", "supervisor.personal_followups.v1", feature]
const detail = api + "sessions/" + id, inbox = api + "personal/project-reports"
const start = (options: {
  entry?: string; seed?: Record<string, string>
  caps?: string[]; session?: Record<string, unknown>; width?: number; locale?: string; empty?: boolean; network?: Network
} = {}) => {
  const session = { ...goalSession(id), root_tool_authority_revision: 7, title: "Supervisor", ...options.session }
  return preview({
    [api + "bootstrap"]: { body: { ...bootstrap, capabilities: options.caps ?? all } },
    [detail]: { headers: { etag: '"3"' }, body: { session } },
    [api + "sessions?kind=root&limit=60&offset=0"]: { body: { sessions: [session], total: 1 } },
    [api + "supervisor/default/approvals"]: { body: { approvals: [] } },
    [api + "subagents/snapshot"]: { body: { schema_version: 1, approvals: [] } },
    [inbox + "/status"]: { body: { unread: 4 } },
    [inbox]: { body: { revision: "inbox", reports: [] } },
    ...(options.empty ? {
      [api + "history/" + id]: { body: {
        session_id: id, is_delta: false, total_message_count: 0, history_start_index: 0,
        next_before_message_id: null, messages: [],
      } },
    } : {}),
    ...options.network,
  }, options.width ?? 430, id, options.locale ?? "zh-CN", options.entry ?? "./ConnectedAppFixture.tsx", options.seed)
}
const menu = "id:personal-actions", dialog = "id:personal-dialog", editor = "id:message-input"
const noWrite = (app: App) => expect(app.requests().every(r => r.method === "GET")).toBe(true)
async function open(app: App) {
  await app.waitFor(menu)
  await app.press(menu)
  await app.waitFor(dialog)
}

test("a personal starter cannot overwrite a late automatic draft", async () => {
  const key = "lotus.composer.recovery.v1", text = "Private unsent note"
  const automatic = {
    origin, resource: id, actor: goalSession(id).root_mode_birth_token, created: now, at: Date.now(), value: text,
  }
  const app = await start({
    entry: "./PersonalRecoveryFixture.tsx", empty: true, caps: [assistant], width: 1240,
    seed: { [key]: JSON.stringify([automatic]) },
  })
  await app.waitFor("text:Holding recovery")
  const button = "id:personal-home-today"
  await app.waitFor(button)
  const early = app.enabled(button)
  if (early) await app.press(button)
  await app.press("id:release")
  await app.waitUntil(() => app.value(editor) === text || !app.storage()[key])
  expect([app.value(editor), !!app.storage()[key], early]).toEqual([text, true, false])
  expect(JSON.parse(app.storage()[key])).toEqual([automatic])
  await app.clear(editor)
  await app.waitUntil(() => app.enabled(button))
  await app.press(button)
  await app.waitUntil(() => !!app.value(editor)?.includes("今天到期"))
  noWrite(app)
})

for (const [name, part] of [
  ["today", "今天到期"], ["reminder", "个人提醒"], ["follow_up", "对方回复"], ["project", "哪个项目"],
]) {
  test("personal shortcut fills one editable draft and never sends " + name, async () => {
    const app = await start({ width: name === "today" ? 1240 : 430 })
    await app.waitFor("text:项目会话")
    await open(app)
    const button = "id:personal-" + name
    await app.waitUntil(() => app.enabled(button))
    await app.press(button)
    await app.waitUntil(() => !app.shows(dialog))
    await app.waitUntil(() => !!app.value(editor)?.includes(part))
    const first = app.value(editor)
    await app.keyboard.press("x")
    expect(app.value(editor)).toBe(first + "x")
    await open(app)
    expect(app.enabled("id:personal-today")).toBe(false)
    expect(app.shows("text:已保留你的草稿。发送或清空后可使用快捷操作。")).toBe(true)
    await app.keyboard.press("escape")
    await app.waitUntil(() => !app.shows(dialog))
    expect(app.value(editor)).toBe(first + "x")
    noWrite(app)
  })
}

test("empty assistant offers starters once and never hides the approval controls", async () => {
  const app = await start({ empty: true, caps: [assistant] })
  await app.waitFor("id:personal-home")
  expect(app.count("id:personal-home-today")).toBe(1)
  expect(app.shows("id:inbox-refresh")).toBe(true)
  await app.press("id:personal-home-today")
  expect(app.value(editor)?.includes("个人待办")).toBe(true)
  expect(app.enabled("id:personal-home-today")).toBe(false)
  noWrite(app)
})

for (const [label, control, page] of [
  ["ledger", "personal-ledger", "ledger-page"], ["followups", "personal-followups", "follow-page"],
  ["reports", "personal-reports", "reports-dialog"],
]) {
  test("assistant opens existing " + label + " without replacing a user draft", async () => {
    const app = await start()
    await app.waitFor("text:项目会话")
    await app.type(editor, "明天再处理")
    await open(app)
    expect(app.enabled("id:personal-today")).toBe(false)
    await app.press("id:" + control)
    await app.waitFor("id:" + page)
    expect(app.count(dialog)).toBe(0)
    await app.press("id:" + (label === "followups" ? "follow" : label) + "-close")
    await app.waitFor(editor)
    expect(app.value(editor)).toBe("明天再处理")
    noWrite(app)
  })
}

test("assistant actions require the host feature and the original owner", async () => {
  const old = await start({ caps: [] })
  await old.waitFor("text:项目会话")
  expect(old.count(menu)).toBe(0)
  noWrite(old)
})
test("assistant never appears on a user project with a lookalike name", async () => {
  const app = await start({ session: { project_id: "other" } })
  await app.waitFor("text:项目会话")
  expect(app.count(menu)).toBe(0)
  noWrite(app)
})
test("assistant exposes only capabilities proven for this account and a custom title survives", async () => {
  const app = await start({ caps: [feature], session: { title: "Studio $&", title_version: 2 } })
  await app.waitFor("text:Studio $&")
  expect(app.accessibility(menu)?.label?.startsWith("Studio $&快捷操作")).toBe(true)
  await open(app)
  expect(app.count("id:personal-ledger")).toBe(0)
  expect(app.count("id:personal-followups")).toBe(0)
  expect(app.count("id:personal-project")).toBe(0)
  expect(app.count("id:personal-reports")).toBe(1)
  noWrite(app)
})
for (const [cause, fields] of Object.entries({
  pending: { has_pending_question: true }, review: { has_pending_approval: true },
  running: { is_running: true, activity: "running" }, missing: { root_tool_authority_revision: undefined },
  incompatible: { execution_compatibility: { execution_allowed: false } },
})) {
  test("assistant only offers drafting on a confirmed idle conversation · " + cause, async () => {
    const app = await start({
      session: fields,
      network: cause === "running" ? {
        [api + "runs/active"]: { body: { sessions: [{ session_id: id, run_id: "current" }] } },
      } : {},
    })
    await app.waitFor("text:项目会话")
    await open(app)
    expect(app.enabled("id:personal-project")).toBe(false)
    expect(app.value(editor)).toBe("")
    noWrite(app)
  })
}

for (const [locale, title] of [
  ["zh-CN", "今日安排"], ["en-US", "Today’s agenda"], ["zh-TW", "今日安排"],
  ["fr-FR", "Ma journée"], ["ja-JP", "今日の予定"], ["hi-IN", "आज की योजना"],
]) {
  test("narrow assistant keeps translated actions inside the dialog · " + locale, async () => {
    const app = await start({ width: 360, locale })
    await app.waitFor("text:项目会话")
    await open(app)
    expect(app.accessibility("id:personal-today")?.label).toBe(title)
    const frame = app.layout(dialog)!
    expect(frame.width > 0 && frame.x >= 0 && frame.x + frame.width <= 360).toBe(true)
    for (const name of ["today", "reminder", "follow_up", "project", "followups", "ledger", "reports"]) {
      const box = app.layout("id:personal-" + name)!
      expect(box.width > 0 && box.x >= frame.x && box.x + box.width <= frame.x + frame.width).toBe(true)
    }
    noWrite(app)
  })
}

test("assistant leaves whitespace-only drafts untouched", async () => {
  const app = await start()
  await app.waitFor("text:项目会话")
  await app.type(editor, "   ")
  await open(app)
  expect(app.enabled("id:personal-today")).toBe(false)
  await app.press("id:personal-close")
  expect(app.value(editor)).toBe("   ")
  noWrite(app)
})

test("a personal request never becomes an Ultra ticket on send", async () => {
  const app = await start({
    session: { thinking_mode: "ultra", root_orchestration_only: true },
    network: { [api + "tickets/scope"]: { body: {
      available: true, readable: true, mutation_enabled: true, binding: { supervisor_session_id: id },
    } } },
  })
  await app.waitFor("text:项目会话")
  await open(app)
  await app.press("id:personal-today")
  await app.waitUntil(() => !!app.value(editor)?.includes("今天到期"))
  expect(app.requests().some(r => r.url.endsWith("/tickets/scope"))).toBe(false)
  await app.press("id:send")
  await app.waitFor("text:无法确认为普通对话。请切换为标准模式或使用其他会话。草稿已保留。")
  expect(app.value(editor)?.includes("今天到期")).toBe(true)
  expect(app.requests().some(r => r.url.endsWith("/tickets/scope"))).toBe(true)
  noWrite(app)
})

test("reviewed file survives an attempted shortcut", async () => {
  const app = await start({ width: 1120 })
  await app.waitFor("text:项目会话")
  await app.waitUntil(() => app.enabled("id:attach-file"))
  app.onPick(() => [{ name: "private.txt", data: new TextEncoder().encode("local only") }])
  await app.press("id:attach-file")
  await app.waitFor("id:file-confirm")
  await app.press("id:file-confirm")
  await app.waitFor("id:file-0")
  await open(app)
  expect(app.enabled("id:personal-today")).toBe(false)
  await app.press("id:personal-close")
  expect(app.count("id:file-0")).toBe(1)
  expect(app.value(editor)).toBe("")
  noWrite(app)
})

test("a change to tool authority before an explicit send keeps the personal draft local", async () => {
  let current = 7
  const app = await start({
    network: { [detail]: () => ({
      headers: { etag: '"3"' },
      body: { session: { ...goalSession(id), root_tool_authority_revision: current, title: "Supervisor" } },
    }) },
  })
  await app.waitFor("text:项目会话")
  await open(app)
  await app.press("id:personal-reminder")
  await app.waitUntil(() => !!app.value(editor)?.includes("个人提醒"))
  current++
  await app.press("id:send")
  await app.waitFor("text:无法核对该会话身份，请刷新会话或升级 Bamboo。")
  expect(app.value(editor)?.includes("个人提醒")).toBe(true)
  noWrite(app)
})

test("sending an edited starter explicitly posts once with the existing Root identity", async () => {
  const app = await start({
    network: { ["POST " + api + "chat"]: r => ({ body: {
      session_id: id, status: "accepted", message_id: JSON.parse(r.body!).message_id, ingress_seq: 1,
    } }) },
  })
  await app.waitFor("text:项目会话")
  await open(app)
  await app.press("id:personal-reminder")
  await app.waitUntil(() => !!app.value(editor)?.includes("个人提醒"))
  await app.keyboard.press("x")
  const edited = app.value(editor)!
  noWrite(app)
  await app.press("id:send")
  const writes = () => app.requests().filter(r => r.method !== "GET")
  await app.waitUntil(() => writes().length > 0)
  expect(writes().length).toBe(1)
  const request = writes()[0]
  expect(request.url).toBe(api + "chat")
  const sent = JSON.parse(request.body!)
  expect(sent.session_id).toBe(id)
  expect(sent.expected_root_mode.birth_token).toBe(goalSession(id).root_mode_birth_token)
  expect(Object.values(sent).includes(edited)).toBe(true)
})

test("unread project count has one visible and accessible entry across widths and split view", async () => {
  const app = await start({ width: 360, network: { [inbox + "/status"]: { body: { unread: 123 } } } })
  const badge = "id:personal-unread", separate = "id:project-reports-unread"
  await app.waitFor(badge)
  expect(app.count(separate)).toBe(0)
  expect(app.accessibility(menu)?.label).toBe("个人助手快捷操作 · 项目报告 · 123 份未读报告")
  expect(app.shows("text:99+")).toBe(true)
  await app.setViewport(1280, 750)
  await app.waitFor(separate)
  expect(app.count(badge)).toBe(0)
  await app.press("id:more-chat")
  await app.press("id:chat-menu-split")
  await app.waitFor(badge)
  expect(app.count(separate)).toBe(0)
  expect(app.requests().filter(r => r.url === inbox + "/status").length).toBe(1)
  expect(app.requests().some(r => r.url === inbox)).toBe(false)
  noWrite(app)
})
