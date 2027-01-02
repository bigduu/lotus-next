import { open, test, expect, type OpenOptions } from "nsh/test"
import { actorSnapshotFixture } from "../../src/test/fixtures/actorSnapshot"

const api = "http://127.0.0.1:19321/api/v1/"
const path = (root = "root") => api + "actors/" + root + "/snapshot?subtree_id=" + root
const board = api + "subagents/team/root", metrics = api + "metrics/sessions?limit=256"
const usage = (session_id: string, total_tokens: number) => ({ session_id, total_token_usage: { total_tokens } })
const snapshot = (n = 9) => ({ headers: { "content-type": "application/json" }, body: actorSnapshotFixture("root", n) })
const contribution = { body: { contributions: [
  { session_id: "actor-0", counts: { finding: 3, evidence: 4, NeverReveal: 900 }, state: "waiting" },
  { session_id: "actor-8", counts: { offer: 1, claim: 1, contract: 2, blocker: 7 }, state: "retired" },
  { session_id: "NeverReveal", counts: { finding: 3000 } },
] } }
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const start = (overrides: Routes = {}, width = 430, locale = "zh-CN") => open("./ActorInspectorFixture.tsx", {
  platform: "macos", width, height: 900, storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
  network: {
    [path()]: snapshot(),
    [board]: contribution,
    [metrics]: { body: [usage("root", 24), usage("actor-0", 0), usage("actor-8", 6), usage("NeverReveal", 8000)] },
    ...overrides,
  },
})

test("team data is opt-in, covers only confirmed members and annotates folded actors", async () => {
  const app = await start()
  await app.waitFor("id:actor-fold-root")
  expect(app.requests().length).toBe(1)
  await app.press("id:actor-fold-actor-0")
  await app.press("id:team-toggle")
  await app.waitFor("text:30 tokens")
  const words = () => app.texts().join("")
  for (const value of ["已统计 3/10 名成员", "256", "0 tokens", "等待团队唤醒", "已退出团队", "发现 3", "验证证据 4", "阻塞 7"])
    expect(words().includes(value)).toBe(true)
  expect(words().includes("NeverReveal")).toBe(false)
  expect(app.shows("id:actor-contribution-actor-0")).toBe(true)
  expect(app.count("id:actor-status-actor-8")).toBe(0)
  expect(app.requests().every(r => r.method === "GET")).toBe(true)
  expect(app.requests().length).toBe(3)
  await app.press("id:team-toggle")
  expect(app.count("id:actor-contribution-actor-0")).toBe(0)
  expect(words().includes("30 tokens")).toBe(false)
  expect(app.count("id:actor-status-actor-8")).toBe(0)
})

async function report(routes: Routes = {}, width = 430, locale = "zh-CN") {
  const app = await start(routes, width, locale)
  await app.waitFor("id:team-toggle")
  await app.press("id:team-toggle")
  await app.waitFor("id:team-total")
  return app
}

test("missing metrics and a genuine zero are distinct at the 256-record limit", async () => {
  const rows = Array.from({ length: 255 }, (_, i) => usage("other-" + i, 55))
  const app = await report({
    [metrics]: { body: [...rows, usage("actor-0", 0), usage("actor-8", 999)] },
    [board]: { status: 404, body: "NeverReveal" },
  })
  expect(app.shows("id:actor-manual")).toBe(true)
  expect(app.shows("text:已统计 1/10 名成员")).toBe(true)
  expect(app.shows("text:0 tokens")).toBe(true)
  expect(app.shows("text:用量暂无数据")).toBe(true)
  expect(app.shows("text:看板贡献暂无数据")).toBe(true)
  expect(app.count("id:team-share-actor-0")).toBe(0)
  expect(app.texts().join("").includes("999")).toBe(false)
  expect(app.texts().join("").includes("NeverReveal")).toBe(false)
  expect(app.requests().length).toBe(3)
})

test("legacy endpoints, bad rows and independent board-only data have an explicit reload path", async () => {
  let revision = 0
  const app = await report({
    [metrics]: () => revision < 2 ? { status: 404 } : { body: [usage("root", 4), usage("root", 2), usage("actor-0", 7.2), usage("actor-8", 41)] },
    [board]: () => revision === 0 ? { status: 500, body: "NeverReveal" } : revision === 1 ? contribution :
      { body: { contributions: [...contribution.body.contributions, { session_id: "actor-0", counts: { blocker: 100 } }] } },
  })
  expect(app.shows("text:已统计 0/10 名成员")).toBe(true)
  expect(app.shows("id:team-board-missing")).toBe(true)
  expect(app.shows("text:0 tokens")).toBe(false)
  expect(app.texts().join("").includes("NeverReveal")).toBe(false)
  revision++
  await app.press("id:team-refresh")
  await app.waitFor("id:actor-contribution-actor-0")
  expect(app.shows("text:用量暂无数据")).toBe(true)
  revision++
  await app.press("id:team-refresh")
  await app.waitFor("text:41 tokens")
  expect(app.shows("text:已统计 1/10 名成员")).toBe(true)
  expect(app.count("id:actor-contribution-actor-0")).toBe(0)
  expect(app.shows("text:看板贡献暂无数据")).toBe(true)
  expect(app.shows("id:team-share-actor-8")).toBe(true)
  expect(app.count("id:team-share-root")).toBe(0)
  expect(app.requests().length).toBe(7)
})

for (const [endpoint, code] of [[board, 401], [metrics, 403]] as const) {
  test("denied team access clears both sources and ignores late results " + code, async () => {
    let deny = false
    const app = await report({
      [board]: () => deny && endpoint === board ? { status: code, body: "NeverReveal" } : { ...contribution, delay: deny ? 300 : 0 },
      [metrics]: () => deny && endpoint === metrics ? { status: code } : { body: [usage("root", 54)], delay: deny ? 300 : 0 },
    })
    expect(app.shows("id:actor-contribution-actor-0")).toBe(true)
    deny = true
    await app.press("id:team-refresh")
    await app.waitFor("id:team-denied")
    await app.wait(370)
    expect(app.shows("text:Bamboo 返回 HTTP " + code)).toBe(true)
    expect(app.shows("text:请核对所有者权限后刷新。")).toBe(true)
    expect(app.count("id:team-total")).toBe(0)
    expect(app.count("id:actor-contribution-actor-0")).toBe(0)
    expect(app.shows("id:actor-status-actor-0")).toBe(true)
    expect(app.texts().join("").includes("NeverReveal")).toBe(false)
    deny = false
    await app.press("id:team-refresh")
    await app.waitFor("id:team-total")
    expect(app.shows("text:54 tokens")).toBe(true)
    expect(app.shows("id:actor-contribution-actor-0")).toBe(true)
    expect(app.count("id:team-denied")).toBe(0)
  })
}

for (const action of ["birth", "switch", "revoke", "team-toggle"]) {
  test("a delayed team read cannot cross " + action, async () => {
    const app = await start({
      [path("next")]: { ...snapshot(), body: actorSnapshotFixture("next", 9) },
      [board]: { ...contribution, delay: 350 },
      [metrics]: { body: [usage("root", 99)], delay: 350 },
    })
    await app.waitFor("id:team-toggle")
    await app.press("id:team-toggle")
    await app.waitUntil(() => app.requests().length === 3)
    await app.press("id:" + action)
    await app.wait(450)
    expect(app.count("id:team-total")).toBe(0)
    expect(app.count("id:actor-contribution-actor-0")).toBe(0)
    expect(app.count("id:team-refresh")).toBe(0)
    expect(app.requests().length).toBe(action === "switch" || action === "birth" ? 4 : 3)
    if (action === "revoke") expect(app.count("id:team-toggle")).toBe(0)
    if (action === "switch") expect(app.shows("id:actor-status-next")).toBe(true)
  })
}

test("team status follows current pending approvals and retains full coverage through filters and folds", async () => {
  const app = await report()
  expect(app.shows("text:10 名成员 · 1 名运行中")).toBe(true)
  await app.press("id:offer")
  expect(app.shows("text:10 名成员 · 0 名运行中")).toBe(true)
  expect(app.texts().join("").includes("待授权 · 等待团队唤醒")).toBe(true)
  await app.press("id:actor-filter-running")
  await app.waitFor("id:actors-empty")
  expect(app.shows("text:已统计 3/10 名成员")).toBe(true)
  await app.press("id:resolved")
  await app.waitFor("id:actor-contribution-actor-0")
  expect(app.shows("text:10 名成员 · 1 名运行中")).toBe(true)
  await app.press("id:team-next")
  expect(app.shows("id:team-member-actor-7")).toBe(true)
  expect(app.count("id:team-member-actor-8")).toBe(0)
  await app.press("id:team-previous")
  expect(app.shows("id:team-member-actor-8")).toBe(true)
  expect(app.requests().length).toBe(3)
})

const transcript = (session_id: string) => ({
  [api + "sessions/" + session_id + "/history?projection=messages"]: { body: {
    session_id, projection: "messages", total_message_count: 1, is_delta: false, truncated: false,
    messages: [{ id: "m", role: "assistant", content: "verified " + session_id, created_at: "2026-01-02T00:00:00Z" }],
  } },
})

test("same-name team jump reveals exactly one folded branch and hands keyboard focus to the selected transcript", async () => {
  const source = snapshot()
  source.body.nodes[1].title = source.body.nodes[9].title = "Twin"
  const app = await report({ [path()]: source, ...transcript("actor-8") })
  expect(app.shows("text:Twin · actor-8 ›")).toBe(true)
  expect(app.count("id:team-member-root")).toBe(0)
  await app.press("id:actor-fold-actor-0")
  await app.type("id:actor-search", "actor-1")
  expect(app.count("id:child-messages-actor-8")).toBe(0)
  await app.press("id:team-member-actor-8")
  await app.waitFor("text:verified actor-8")
  expect(app.value("id:actor-search")).toBe("")
  await app.wait(100)
  await app.keyboard.press("space")
  expect(app.count("text:verified actor-8")).toBe(0)
  expect(app.count("id:child-messages-actor-8")).toBe(0)
  expect(app.shows("id:actor-hidden-actor-0")).toBe(true)
  expect(app.requests().length).toBe(4)
})

test("jump keeps matching filters and explicit folding still closes an opened transcript", async () => {
  const app = await report(transcript("actor-8"))
  await app.type("id:actor-search", "actor-8")
  await app.press("id:actor-fold-actor-0")
  await app.press("id:team-member-actor-8")
  await app.waitFor("text:verified actor-8")
  expect(app.value("id:actor-search")).toBe("actor-8")
  await app.press("id:actor-fold-actor-0")
  expect(app.count("id:child-messages-actor-8")).toBe(0)
  expect(app.count("text:verified actor-8")).toBe(0)
  expect(app.requests().length).toBe(4)
})

test("a report jump selects the correct actor page without loading intermediate messages", async () => {
  const app = await report({ [path()]: snapshot(32), ...transcript("actor-30") })
  expect(app.shows("text:1 / 7")).toBe(true)
  expect(app.count("id:child-messages-actor-30")).toBe(0)
  for (let i = 0; i < 4; i++) await app.press("id:team-next")
  await app.press("id:team-member-actor-30")
  await app.waitFor("text:verified actor-30")
  expect(app.shows("text:2 / 2")).toBe(true)
  expect(app.count("id:actor-status-root")).toBe(0)
  expect(app.requests().length).toBe(4)
})

const cursor = (revision: number) => "at1-" + "a".repeat(64) + "-" + revision
test("activity leaves the report in place, a membership change refreshes costs and stream loss pauses it", async () => {
  let revision = 1, count = 9, costs = 0
  const app = await report({
    [path()]: () => ({ headers: snapshot().headers, body: actorSnapshotFixture("root", count, cursor(revision)) }),
    [metrics]: () => ({ body: [usage("root", ++costs * 17), usage("actor-8", 3)] }),
  })
  await app.waitFor("text:watch tree.root")
  expect(app.shows("text:20 tokens")).toBe(true)
  revision = 4
  await app.press("id:burst")
  await app.waitUntil(() => app.requests().length >= 4 && app.shows("id:team-total"))
  expect(costs).toBe(1)
  expect(app.shows("text:20 tokens")).toBe(true)
  count = 8
  revision = 6
  await app.press("id:later")
  await app.waitFor("text:34 tokens")
  expect(costs).toBe(2)
  expect(app.shows("text:已统计 1/9 名成员")).toBe(true)
  expect(app.count("id:team-member-actor-8")).toBe(0)
  await app.press("id:lost")
  await app.waitFor("id:actor-manual")
  expect(app.count("id:team-total")).toBe(0)
  expect(app.count("id:actor-contribution-actor-0")).toBe(0)
  await app.waitFor("id:actor-gap")
  await app.press("id:reload-pane")
  await app.waitFor("text:51 tokens")
  expect(costs).toBe(3)
})

for (const [locale, title, finding, units] of [
  ["zh-CN", "团队用量与贡献", "发现 3", "tokens"],
  ["en-US", "Team usage & contributions", "Findings 3", "tokens"],
  ["zh-TW", "團隊用量與貢獻", "發現 3", "tokens"],
  ["ja-JP", "チームの使用量と貢献", "発見 3", "トークン"],
  ["fr-FR", "Utilisation et contributions", "Constats 3", "jetons"],
  ["hi-IN", "टीम का उपयोग और योगदान", "निष्कर्ष 3", "टोकन"],
]) {
  test("team report and contribution labels in a narrow panel " + locale, async () => {
    const app = await report({}, 320, locale)
    await app.waitFor("text:" + title)
    expect(app.shows("text:30 " + units)).toBe(true)
    expect(app.texts().join("").includes(finding)).toBe(true)
    expect(app.texts().join("").includes("{{")).toBe(false)
    expect(app.texts().join("").includes("256")).toBe(true)
    expect(app.enabled("id:team-next")).toBe(true)
    await app.press("id:team-toggle")
    expect(app.count("id:team-total")).toBe(0)
  })
}

test("no report is offered when a root has no confirmed children", async () => {
  const app = await start({ [path()]: snapshot(0) })
  await app.waitFor("id:actor-status-root")
  expect(app.count("id:team-toggle")).toBe(0)
  expect(app.requests().length).toBe(1)
})

test("a new snapshot losing permission drops the open report and all its folded badges", async () => {
  let active = true
  const app = await report({ [path()]: () => active ? snapshot() : { status: 403 } })
  await app.press("id:actor-fold-root")
  active = false
  await app.press("id:reload-pane")
  await app.waitFor("id:panel-error")
  expect(app.count("id:team-total")).toBe(0)
  expect(app.count("id:team-toggle")).toBe(0)
  expect(app.requests().length).toBe(4)
})

test("the latest contribution and token totals replace the previous report only while expanded", async () => {
  let reads = 0
  const app = await open("./ActorInspectorFixture.tsx", {
    platform: "macos", width: 430, height: 820, clock: {}, network: {
      [path()]: snapshot(), [board]: contribution,
      [metrics]: () => ({ body: [usage("root", ++reads * 100)] }),
    },
  })
  await app.waitFor("id:team-toggle")
  await app.press("id:team-toggle")
  await app.waitFor("text:100 tokens")
  await app.clock!.fastForward(30_001)
  await app.waitFor("text:200 tokens")
  expect(app.shows("text:100 tokens")).toBe(false)
  await app.press("id:team-toggle")
  await app.clock!.fastForward(60_001)
  expect(reads).toBe(2)
  expect(app.requests().length).toBe(5)
})

test("a paused report restarts with newly authorized data", async () => {
  let reads = 0
  const app = await report({ [metrics]: () => ({ body: [usage("root", ++reads * 12)] }) })
  expect(app.shows("text:12 tokens")).toBe(true)
  // macOS devices cannot always simulate a background transition. Closing
  // and reopening exercises the same cancellation boundary on those hosts.
  let simulate = true
  try {
    await app.setLifecycle("background")
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    simulate = false
    await app.press("id:team-toggle")
  }
  expect(app.count("id:team-total")).toBe(0)
  expect(app.count("id:actor-contribution-actor-0")).toBe(0)
  if (simulate) await app.setLifecycle("active")
  else await app.press("id:team-toggle")
  await app.waitFor("text:24 tokens")
  expect(reads).toBe(2)
})

test("a reconnect rejected by the actor snapshot never starts a new report against the old members", async () => {
  let allowed = true
  const app = await report({ [path()]: () => allowed
    ? { headers: snapshot().headers, body: actorSnapshotFixture("root", 9, cursor(1)) }
    : { status: 403, delay: 180 } })
  await app.waitFor("text:watch tree.root")
  await app.press("id:lost")
  await app.waitFor("id:actor-gap")
  allowed = false
  await app.press("id:reload-pane")
  await app.waitFor("id:panel-error")
  expect(app.count("id:team-total")).toBe(0)
  expect(app.requests().filter(r => r.url === board || r.url === metrics).length).toBe(2)
})

test("fold all follows the visible action after jumping through a temporary route", async () => {
  const app = await report(transcript("actor-8"))
  await app.press("id:actor-fold-actor-0")
  await app.press("id:team-member-actor-8")
  await app.waitFor("text:verified actor-8")
  expect(app.shows("text:收起分支")).toBe(true)
  await app.press("id:actor-fold-all")
  expect(app.count("id:child-messages-actor-8")).toBe(0)
  expect(app.shows("text:展开全部")).toBe(true)
})

test("a different managed profile at the same origin, session and birth requires a new opt-in", async () => {
  const local = (url: string) => url.replace(":19321/", ":49562/")
  let visits = 0
  const app = await start({
    [local(path())]: () => {
      const current = snapshot()
      current.body.nodes[1].title = "Visit " + (++visits)
      return current
    },
    [local(board)]: () => visits === 1 ? contribution : { body: { contributions: [] } },
    [local(metrics)]: () => ({ body: [usage("root", visits * 13)] }),
  })
  await app.waitFor("id:team-toggle")
  await app.press("id:profile")
  await app.waitFor("text:Visit 1")
  await app.press("id:team-toggle")
  await app.waitFor("text:13 tokens")
  expect(app.shows("id:actor-contribution-actor-0")).toBe(true)
  await app.press("id:profile")
  await app.waitFor("text:Visit 2")
  expect(app.count("id:team-total")).toBe(0)
  expect(app.count("id:actor-contribution-actor-0")).toBe(0)
  expect(app.requests().length).toBe(5)
  await app.press("id:team-toggle")
  await app.waitFor("text:26 tokens")
  expect(app.count("id:actor-contribution-actor-0")).toBe(0)
})
