import { open, test, expect, type OpenOptions } from "nsh/test"
import type { FollowupSnapshot, Watch, Report } from "../../src/lib/followups/protocol"
import { feature } from "./followups/Service"
import { validTicket } from "./followups/Controller"

const base = "http://127.0.0.1:19327"
const api = base + "/api/v1/"
const path = api + "personal/followups"
const summary = path + "/status"
const actions = path + "/actions"
const sessions = api + "sessions?kind=root&limit=60&offset=0"
const supervisor = { id: "bamboo-default-supervisor", title: "Personal Bot", kind: "root", created_at: "2026-12-11T12:12:00Z" }
const empty: FollowupSnapshot = { revision: "r0", paused: false, settings: null, next_brief_at: null, watches: [], reports: [] }
const status = { active: 0, unread: 0, proposed: 0, paused: false }
const watch: Watch = {
  id: "one", goal: "Check invoices", status: "active", source: { kind: "inbox" }, reason: "waiting",
  last_check_at: null, next_check_at: null, expires_at: "2034-01-01T01:00:00Z",
}
const first = { ...empty, watches: [watch] }
const report: Report = {
  id: "rpt", kind: "update", text: "Review invoice figures", read: false,
  watch_id: watch.id, created_at: "2026-12-29T15:00:00Z",
}

const bootstrap = {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
  capabilities: [feature],
}

type Network = Exclude<NonNullable<OpenOptions["network"]>, string>
async function start(network: Network = {}, width = 1180, locale = "zh-CN") {
  const app = await open("./App.tsx", {
    platform: "macos", width, height: width < 800 ? 760 : 850,
    storage: { "lotus.backend": base, "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [api + "sessions?kind=root&limit=60&offset=0"]: {
        body: { sessions: [supervisor], total: 1 },
      },
      [api + "execute/defaults"]: { body: { provider: "local", model: "alpha" } },
      [base + "/v1/bamboo/provider-catalog"]: { body: {
        providers: [{ id: "local", display_name: "Test", enabled: true }],
        models: [{ reference: { provider: "local", model: "alpha" } }],
      } },
      [api + "projects"]: { body: { projects: [
        { id: "lab", name: "Lab", status: "active", revision: 1 },
        { id: "old", name: "Archive", status: "archived", revision: 2 },
      ] } },
      [summary]: { body: status },
      [path]: { body: empty },
      ...network,
    },
  })
  if (width < 768) {
    await app.waitFor("id:toggle-nav", { timeout: 9000 })
    await app.press("id:toggle-nav")
  }
  await app.waitFor("id:show-settings", { timeout: 9000 })
  return app
}

async function visit(network: Network = {}, width = 1160) {
  const app = await start(network, width)
  await app.waitFor("id:open-followups")
  await app.waitUntil(() => app.requests().some((r) => r.url === summary))
  expect(app.requests().some((r) => r.url === path)).toBe(false)
  await app.press("id:open-followups")
  await app.waitFor("id:follow-page")
  return app
}

for (const kind of ["legacy", "absent", "guest"] as const) {
  test("private follow-ups stay offline for " + kind + " and never create an assistant", async () => {
    const app = await start({
      [api + "bootstrap"]: { body: {
        ...bootstrap, auth: kind === "guest" ? { ...bootstrap.auth, request_state: "unauthenticated" } : bootstrap.auth,
        capabilities: kind === "legacy" ? [] : [feature],
      } },
      [sessions]: { body: { sessions: [
        { id: "c", title: "Ordinary chat", kind: "root" }, ...(kind === "absent" ? [] : [supervisor]),
      ], total: kind === "absent" ? 1 : 2 } },
    })
    await app.waitFor("text:Ordinary chat")
    expect(app.count("id:open-followups")).toBe(0)
    expect(app.requests().some((r) => r.url.includes("/personal/") || r.method === "POST")).toBe(false)
  })
}

test("an explicit source, note, pause, resume and confirmed removal use exactly the latest revision", async () => {
  const writes: any[] = []
  const app = await visit({
    ["POST " + actions]: (req) => {
      const cmd = JSON.parse(req.body!)
      writes.push(cmd)
      const row = { ...watch, status: cmd.action === "pause" ? "paused" : "active",
        reason: cmd.action === "start" ? "waiting" : null,
        next_check_at: cmd.action === "signal" ? "2026-12-30T04:00:00Z" : null,
      }
      return { body: { ...empty, revision: "r" + writes.length, watches: cmd.action === "remove" ? [] : [row],
        settings: { language: "zh-CN", timezone: writes[0].timezone, morning: null, evening: null, quiet_from: null, quiet_until: null },
      } }
    },
  })
  await app.waitFor("id:follow-goal")
  await app.type("id:follow-goal", "Check invoices")
  await app.press("id:follow-source")
  await app.waitFor("text:我补充的进展")
  await app.press("text:我补充的进展")
  expect(app.texts().join("").includes("不会读取邮箱")).toBe(true)
  await app.press("id:follow-start")
  await app.waitFor("id:follow-signal-one")
  expect(writes[0].goal).toBe("Check invoices")
  expect(writes[0].source).toEqual({ kind: "inbox" })
  expect(writes[0].language).toBe("zh-CN")
  expect(!!writes[0].timezone).toBe(true)
  await app.press("id:follow-signal-one")
  await app.type("id:follow-note", "Reviewed")
  await app.press("id:follow-submit-note")
  await app.waitFor("id:follow-pause-one")
  expect(writes[1].text).toBe("Reviewed")
  expect(writes[1].event_id.length).toBe(36)
  await app.press("id:follow-pause-one")
  await app.waitFor("id:follow-resume-one")
  await app.press("id:follow-resume-one")
  await app.waitFor("id:follow-remove-one")
  await app.press("id:follow-remove-one")
  await app.waitFor("id:cancel")
  await app.press("id:cancel")
  expect(writes.length).toBe(4)
  await app.press("id:follow-remove-one")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:follow-goal")
  expect(writes.map((x) => [x.action, x.expected_revision])).toEqual([
    ["start", "r0"], ["signal", "r1"], ["pause", "r2"], ["resume", "r3"], ["remove", "r4"],
  ])
  expect(app.requests().some((r) => r.method !== "GET" && r.url !== actions)).toBe(false)
})

test("brief schedule validates quiet hours in compact layout and guards a dirty close", async () => {
  const writes: any[] = []
  const app = await visit({
    ["POST " + actions]: (req) => {
      const data = JSON.parse(req.body!)
      writes.push(data)
      return { body: { ...empty, settings: data.settings, revision: "r1", next_brief_at: "2035-03-21T00:30:00Z" } }
    },
  }, 430)
  await app.waitFor("id:follow-tab-briefs")
  await app.press("id:follow-tab-briefs")
  await app.waitFor("id:follow-zone")
  await app.clear("id:follow-zone")
  await app.type("id:follow-zone", "Asia/Shanghai")
  await app.press("id:follow-enable-quiet_from")
  expect(app.enabled("id:follow-save-briefs")).toBe(false)
  await app.press("id:follow-enable-quiet_until")
  await app.press("id:follow-close")
  await app.waitFor("id:cancel")
  await app.press("id:cancel")
  expect(app.value("id:follow-zone")).toBe("Asia/Shanghai")
  expect(app.enabled("id:follow-save-briefs")).toBe(true)
  await app.press("id:follow-save-briefs")
  await app.waitUntil(() => app.texts().join("").includes("已保存"))
  expect(writes).toEqual([{
    action: "configure", expected_revision: "r0",
    settings: { language: "zh-CN", timezone: "Asia/Shanghai", morning: "08:30", evening: null, quiet_from: "22:00", quiet_until: "07:00" },
  }])
})

test("the sidebar receives counts only and marking reports read is explicit", async () => {
  const data = { ...first, reports: [report, { ...report, id: "rpt2", text: "Second report" }] }
  const commands: object[] = []
  const app = await start({
    [summary]: { body: { ...status, unread: 2, text: "Private content" } },
    [path]: { body: data },
    ["POST " + actions]: (req) => {
      commands.push(JSON.parse(req.body!))
      return { body: { ...data, revision: "new", reports: data.reports.map((r) => ({ ...r, read: true })) } }
    },
  })
  await app.waitFor("id:follow-count")
  expect(app.texts().join("").includes("Private content")).toBe(false)
  expect(app.requests().some((r) => r.url === path)).toBe(false)
  await app.press("id:open-followups")
  await app.waitFor("id:follow-read-all")
  expect(commands.length).toBe(0)
  await app.press("id:follow-read-all")
  await app.waitUntil(() => !app.shows("id:follow-read-all"))
  expect(commands).toEqual([{ action: "ack", ids: ["rpt", "rpt2"], expected_revision: "r0" }])
  await app.press("id:follow-close")
  await app.waitFor("id:open-followups")
  expect(app.count("id:follow-count")).toBe(0)
  expect(app.texts().join("").includes("Second report")).toBe(false)
})

for (const result of [403, 409, 503, "wrong", "stale"] as const) {
  test("write result " + result + " never replays an operation or carries its private text outside the panel", async () => {
    let reads = 0
    const app = await visit({
      [path]: () => ({ body: ++reads === 1 ? first : { ...first, revision: "r2" } }),
      ["POST " + actions]: typeof result === "number" ? { status: result, body: {} } : { body:
        result === "stale" ? { ...first, watches: [{ ...watch, status: "paused" }] } : { ...first, revision: "r1" },
      },
    })
    await app.waitFor("id:follow-pause-one")
    await app.press("id:follow-pause-one")
    if (result === 403 || result === 409) {
      await app.waitUntil(() => reads === 2 && app.shows("id:follow-pause-one"))
      expect(app.shows("id:follow-notice")).toBe(true)
    } else {
      await app.waitFor("id:follow-retry")
      expect(reads).toBe(1)
      expect(app.count("id:watch-one")).toBe(0)
      await app.press("id:follow-retry")
      await app.waitFor("id:follow-pause-one")
    }
    expect(reads).toBe(2)
    expect(app.requests().filter((r) => r.url === actions).length).toBe(1)
    await app.press("id:follow-close")
    await app.waitFor("id:open-followups")
    expect(app.texts().join("").includes(watch.goal)).toBe(false)
  })
}

for (const [action, input, submit, value] of [
  ["start", "follow-goal", "follow-start", "  Check invoices  "],
  ["signal", "follow-note", "follow-submit-note", "  Reviewed  "],
  ["configure", "follow-zone", "follow-save-briefs", "Asia/Shanghai"],
] as const) {
  test("a failed owner check preserves the edit until an explicit retry · " + action, async () => {
    let verify = false, checks = 0
    const writes: string[] = []
    const app = await visit({
      [path]: { body: action === "signal" ? first : empty },
      [api + "bootstrap"]: () => verify && ++checks === 1 ? { status: 503 } : { body: bootstrap },
      ["POST " + actions]: req => {
        const body = JSON.parse(req.body!)
        writes.push(body.goal ?? body.text ?? body.settings.timezone)
        const settings = body.settings ?? {
          language: body.language, timezone: body.timezone, morning: null, evening: null, quiet_from: null, quiet_until: null,
        }
        const row = body.action === "signal"
          ? { ...watch, reason: null, next_check_at: "2034-01-01T00:00:00Z" }
          : { ...watch, source: body.source, goal: body.goal }
        return { body: { ...empty, revision: "r1", settings: body.action === "signal" ? null : settings,
          watches: body.action === "configure" ? [] : [row] } }
      },
    })
    if (action !== "start") {
      const link = action === "configure" ? "id:follow-tab-briefs" : "id:follow-signal-one"
      await app.waitFor(link)
      await app.press(link)
    }
    const field = "id:" + input, save = "id:" + submit
    await app.waitFor(field)
    if (action === "configure") await app.clear(field)
    await app.type(field, value)
    verify = true
    await app.press(save)
    await app.waitUntil(() => checks > 0 && app.shows("id:follow-notice") &&
      (app.shows("id:follow-retry") || (app.shows(save) && app.enabled(save))))
    expect(writes).toEqual([])
    expect(app.value(field)).toBe(value)
    expect(app.texts().some(text => text.includes("未提交"))).toBe(true)
    expect(checks).toBe(1)
    await app.press(save)
    await app.waitFor("text:已保存")
    expect(checks).toBe(2)
    expect(writes).toEqual([value.trim()])
  })
}

test("a lost receipt after posting a note cannot be retried as a failed owner check", async () => {
  const app = await visit({ [path]: { body: first }, ["POST " + actions]: { status: 503 } })
  await app.waitFor("id:follow-signal-one")
  await app.press("id:follow-signal-one")
  await app.type("id:follow-note", "Private draft")
  await app.press("id:follow-submit-note")
  await app.waitFor("id:follow-retry")
  expect(app.shows("id:follow-submit-note")).toBe(false)
  expect(app.texts().some(text => text.includes("无法确认是否已保存"))).toBe(true)
  await app.press("id:follow-retry")
  await app.waitFor("id:follow-signal-one")
  expect(app.requests().filter(r => r.url === actions).length).toBe(1)
})

test("a denied bootstrap before submission clears the owner panel without posting a note", async () => {
  let denied = false
  const app = await visit({
    [api + "bootstrap"]: () => denied ? { status: 403, body: {} } : { body: bootstrap },
    [path]: { body: first },
  })
  await app.waitFor("id:follow-signal-one")
  await app.press("id:follow-signal-one")
  await app.type("id:follow-note", "Private draft")
  denied = true
  await app.press("id:follow-submit-note")
  await app.waitFor("id:show-settings")
  expect(app.count("id:open-followups")).toBe(0)
  expect(app.requests().some((r) => r.url === actions)).toBe(false)
  expect(app.texts().join("").includes("Private draft")).toBe(false)
})

test("ticket access is explicit, and a rejected id stays editable without retrying", async () => {
  const app = await visit({ ["POST " + actions]: { status: 400, body: {} } })
  await app.waitFor("id:follow-goal")
  await app.type("id:follow-goal", "Wait for review")
  await app.press("id:follow-source")
  await app.waitFor("text:指定工单")
  await app.press("text:指定工单")
  await app.waitFor("id:follow-ticket")
  expect(app.enabled("id:follow-start")).toBe(false)
  await app.type("id:follow-ticket", "  T-45 ")
  await app.press("id:follow-start")
  await app.waitUntil(() => app.shows("id:follow-notice") && app.enabled("id:follow-start"))
  expect(app.value("id:follow-goal")).toBe("Wait for review")
  const written = app.requests().filter((r) => r.url === actions)
  expect(written.length).toBe(1)
  expect(JSON.parse(written[0].body!).source).toEqual({ kind: "ticket", ticket_id: "T-45" })
})

test("expired and proposed requests require consent and capacity", async () => {
  const watches: Watch[] = [
    ...Array.from({ length: 8 }, (_, i) => ({ ...watch, id: "active" + i })),
    { ...watch, id: "suggestion", status: "proposed" },
    { ...watch, id: "past", status: "expired" },
  ]
  const app = await visit({ [path]: { body: { ...empty, watches } } })
  await app.waitFor("id:follow-resume-suggestion")
  expect(app.enabled("id:follow-resume-suggestion")).toBe(false)
  expect(app.enabled("id:follow-resume-past")).toBe(false)
  expect(app.count("id:follow-add")).toBe(0)
  expect(app.texts().join("").includes("不会代你发消息")).toBe(true)
  expect(app.requests().some((r) => r.url === actions)).toBe(false)
})

test("a proposed agenda watch stays dormant until reviewed, and global pause never pauses a different item", async () => {
  const proposed: Watch = { ...watch, status: "proposed", source: { kind: "agenda" } }
  const active: Watch = { ...proposed, status: "active" }
  const writes: object[] = []
  const app = await visit({
    [path]: { body: { ...empty, watches: [proposed] } },
    ["POST " + actions]: (req) => {
      const cmd = JSON.parse(req.body!)
      writes.push(cmd)
      return { body: {
        ...empty, paused: cmd.action === "pause_all", revision: "r" + writes.length, watches: [active],
        settings: { language: "zh-CN", timezone: cmd.timezone ?? "UTC", morning: null, evening: null, quiet_from: null, quiet_until: null },
      } }
    },
  })
  await app.waitFor("id:follow-resume-one")
  expect(writes).toEqual([])
  await app.press("id:follow-resume-one")
  await app.waitFor("id:follow-pause-one")
  await app.press("id:follow-pause-all")
  await app.waitFor("text:等待恢复检查")
  await app.press("id:follow-pause-all")
  await app.waitFor("text:跟进中")
  expect(writes.length).toBe(3)
  expect(writes.slice(1)).toEqual([
    { action: "pause_all", expected_revision: "r1" }, { action: "resume_all", expected_revision: "r2" },
  ])
})

const identityUrl = api + "sessions/" + supervisor.id
for (const identity of ["valid", "no-timestamp", "foreign", "child", "unavailable"] as const) {
  test("when the first sixty chats omit Supervisor the owner is verified without creating one: " + identity, async () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ kind: "root", id: "c" + i, title: "Chat " + i }))
    const app = await start({
      [sessions]: { body: { sessions: rows, total: 62 } },
      [identityUrl]: identity === "unavailable" ? { status: 404, body: {} } : { body: { session: {
        ...supervisor,
        id: identity === "foreign" ? "other" : supervisor.id,
        created_at: identity === "no-timestamp" ? undefined : supervisor.created_at,
        kind: identity === "child" ? "child" : "root",
      } } },
    })
    await app.waitFor("text:Chat 0")
    await app.waitUntil(() => app.requests().some((r) => r.url === identityUrl), { timeout: 3000 })
    if (identity === "valid") {
      await app.waitFor("id:open-followups")
      await app.press("id:open-followups")
      await app.waitFor("id:follow-goal")
    } else {
      await app.wait(100)
      expect(app.count("id:open-followups")).toBe(0)
      expect(app.requests().some((r) => r.url.startsWith(path))).toBe(false)
    }
    expect(app.requests().some((r) => r.method === "POST")).toBe(false)
  })
}

test("an updated revision with a still-waiting inbox is not evidence of a saved note", async () => {
  const app = await visit({
    [path]: { body: first },
    ["POST " + actions]: { body: { ...first, revision: "r1" } },
  })
  await app.waitFor("id:follow-signal-one")
  await app.press("id:follow-signal-one")
  await app.type("id:follow-note", "Reviewed")
  await app.press("id:follow-submit-note")
  await app.waitUntil(() => app.shows("id:follow-retry") || app.shows("id:follow-signal-one"))
  expect(app.shows("id:follow-retry")).toBe(true)
  expect(app.requests().filter((r) => r.url === actions).length).toBe(1)
})

test("ticket identifiers obey the UTF-8 limit and exclude control characters", () => {
  expect(validTicket("工".repeat(85) + "a")).toBe(true)
  expect(validTicket("工".repeat(85) + "ab")).toBe(false)
  expect(validTicket("one\ntwo")).toBe(false)
  expect(validTicket("   ")).toBe(false)
})

test("a delayed read from an earlier visit cannot replace the form after closing and reopening", async () => {
  let reads = 0
  const app = await visit({
    [path]: () => ++reads === 1 ? { delay: 1000, body: first } : { body: empty },
  })
  await app.waitUntil(() => reads === 1)
  await app.press("id:follow-close")
  await app.waitFor("id:open-followups")
  await app.press("id:open-followups")
  await app.waitFor("id:follow-goal")
  await app.type("id:follow-goal", "A new edit")
  await app.wait(1100)
  expect(app.value("id:follow-goal")).toBe("A new edit")
  expect(app.count("id:watch-one")).toBe(0)
  expect(reads).toBe(2)
})
