import { expect, test, type App, type OpenOptions } from "nsh/test"
import { api, created_at, envelope, managed, manager, openAccess, request, runner, scope, start, ticket, work, worker } from "./ProjectParityNetwork"

const manifest = api + "projects/p1", trees = manifest + "/worktrees"
const project = { id: "p1", name: "Engine", project_manager_session_id: "manager", status: "active",
  revision: 3, project_path: "/repo", created_at: "2025-12-01T00:00:00Z" }
const summary = manager + "/orchestration", board = "POST " + work + "project-board", inspect = "POST " + work + "inspect"
const paths = { project_id: "p1", repositories: [{ path: "/checkout", worktrees: [{ path: "/tree", branch: "fix" }] }] }
const url = "https://github.com/example/engine/pull/7", head = "a".repeat(40)
const reportUrl = "https://lab.example.org/repo/ui/-/merge_requests/12"
const report = "Worker notes\n" + reportUrl + "\nhttps://owner:pass@example.org/pull/1"
const sha256 = crypto.createHash("sha256").update(new TextEncoder().encode(report)).digest("hex")
const artifact = work + "artifacts/" + sha256
const task = { delivery: true, delivery_task: "release" }
const forge = {
  request: { ...task, delivery_v3: { id: "forge", revision: 1, source: { provider: "github" } },
    repository: "example/engine", head, base: "dev", conditions: ["ci_passed", "review_passed"].map(kind => ({ kind, target: "7" })) },
  observations: ["satisfied", "unavailable"], evidence: { 0: { url }, 1: { url } },
  observed_at: created_at, timed_out: false, satisfied: false,
}
const proof = { request: { ...task, delivery_v3: { id: "report", revision: 1,
  source: { provider: "ticket", submission: "submit", report: { head } } },
  conditions: [{ kind: "report_passed", target: "w" }] },
  observations: ["satisfied"], observed_at: created_at, timed_out: false, satisfied: true }
const progress = { session_id: "manager", created_at, observed_at: created_at, ready: [], blocked: [],
  scoped_actions_v2: { project_id: "p1", items: [] }, delivery_status: "awaiting_evidence", delivery_targets: [forge, proof] }
const base = { ...ticket, accepted_submission: null, depends_on: [] as string[] }
const delivered = { ...base, state: "submitted", generation: 1, current_submission: "submit",
  contract: { ...base.contract, title: "Ship", user_acceptance_required: true } }
const ident = { work_id: "w", generation: 1, contract_revision: 1 }
const runtime = { session_id: "one", run_id: "run" }
const attempt = { ...ident, id: "a", state: "submitted", authority_epoch: 1, runtime,
  workspace: { worktree: "/tree", branch: "fix" } }
const submission = { ...ident, id: "submit", assignment_id: "a", stale: false, runtime,
  artifacts: [{ uri: "artifact://ticket/" + sha256, sha256 }], evidence: [] }
const details = { ticket: delivered, requests: [], sections: ["assignments", "requests", "submissions"],
  assignments: [attempt], submissions: [submission],
  managed_admissions: { a: { target_session_id: "one", run_id: "run", target_created_at: created_at } } }
const inspected = (view: object) => ({ body: { ...envelope, data: [view] } })
const rows = (items: object[]) => ({ ...envelope, data: { project_id: "p1",
  rows: items.map(ticket => ({ ticket, stage: "todo" })), counts: { total: items.length, todo: items.length,
    doing: 0, testing: 0, done: 0, blocked: 0, cancelled: 0 } } })
const card = (id: string, ...depends_on: string[]) => ({ ...base, id, depends_on, contract: { ...base.contract, title: id } })
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const count = (app: App, path: string) => app.requests().filter(r => r.url === path).length
function readOnly(app: App) {
  expect(app.requests().filter(r => r.method !== "GET" && !["project-board", "inspect", "sprints/list"]
    .some(path => r.method === "POST" && r.url === work + path)).map(r => r.url)).toEqual([])
}
async function launch(extra: Routes = {}, locale = "zh-CN", width = 600) {
  const app = await start({
    [manifest]: { body: project }, [board]: { body: rows([delivered, card("next", "w")]) },
    [trees]: { body: paths }, [summary]: { body: progress }, [inspect]: inspected(details),
    [artifact]: { body: report }, ...extra,
  }, locale, width, "./ProjectVisitFixture.tsx")
  await app.press("id:work")
  await app.waitFor("id:work-list")
  await app.waitUntil(() => app.enabled("id:work-list"))
  return app
}
async function delivery(extra: Routes = {}, locale?: string, width?: number) {
  const app = await launch(extra, locale, width)
  await app.press("id:work-delivery")
  await app.waitFor("id:delivery-ready")
  return app
}

test("delivery is opt-in, keeps verified submissions after restart, and separates review from CI", async () => {
  const app = await launch()
  expect([summary, trees, work + "inspect"].map(path => count(app, path))).toEqual([0, 0, 0])
  expect(app.count("id:work-delivery")).toBe(1)
  await app.press("id:work-delivery")
  await app.waitFor("id:delivery-ready")
  const all = app.texts().join(" ")
  for (const label of ["example/engine #7", "aaaaaaaa", "dev", "CI · 通过", "审阅 · 未确认",
    "待你处理 · 1", "第 1 批", "第 2 批", "/checkout", "fix"])
    if (!all.includes(label)) throw Error("Missing " + label + " in " + all)
  expect(app.count("id:delivery-worker-w")).toBe(1)
  expect(app.count("id:delivery-related-0")).toBe(1)
  expect(count(app, artifact)).toBe(0)
  await app.press("id:delivery-change-0")
  await app.waitFor("text:" + url)
  await app.press("id:link-cancel")
  await app.press("id:report-" + sha256)
  await app.waitFor("id:worker-report")
  expect(app.count("id:report-link-0")).toBe(1)
  expect(app.count("id:report-link-1")).toBe(0)
  await app.press("id:report-link-0")
  await app.waitFor("text:" + reportUrl)
  await app.press("id:link-cancel")
  const seen = count(app, worker)
  await app.press("id:delivery-worker-w")
  await app.waitFor("text:Selected one")
  expect(count(app, worker)).toBeGreaterThan(seen)
  readOnly(app)
})

test("delivery keeps the order on older hosts but never ranks cycles or absent prerequisites", async () => {
  const app = await delivery({ [summary]: { status: 404 },
    [board]: { body: rows([card("a", "b"), card("b", "a"), card("c", "missing"), card("d")]) } })
  expect(app.count("text:顺序待确认")).toBe(3)
  expect(app.count("text:第 1 批")).toBe(1)
  expect(app.count("id:delivery-change-0")).toBe(0)
  expect(count(app, work + "inspect")).toBe(0)
  expect(count(app, trees)).toBe(0)
  expect(app.shows("text:记录不可用，请刷新后重试。")).toBe(true)
  readOnly(app)
})

for (const [reason, wrong] of [
  ["project", { ...progress, scoped_actions_v2: { project_id: "p2", items: [] } }],
  ["route", { ...progress, wait_routes: { project_id: "p2", items: [] } }],
  ["manager creation", { ...progress, created_at: "2026-01-02T00:00:00Z" }],
  ["manager ID", { ...progress, session_id: "other" }],
  ["missing owner proof", { ...progress, scoped_actions_v2: undefined }],
  ["oversized receipt set", { ...progress, delivery_targets: Array(17).fill(forge) }],
] as const) test("delivery rejects wrong " + reason + " without hiding independently verified tickets", async () => {
  const app = await delivery({ [summary]: { body: wrong } })
  expect(app.texts().join("").includes("example/engine")).toBe(false)
  expect(app.count("id:delivery-ticket-w")).toBe(1)
  expect(app.count("id:delivery-change-0")).toBe(0)
  readOnly(app)
})

for (const [reason, wrong] of [
  ["revision", { ...details, ticket: { ...delivered, record_revision: 8 } }],
  ["generation", { ...details, ticket: { ...delivered, generation: 2 } }],
  ["assignment", { ...details, assignments: [{ ...attempt, id: "other" }] }],
  ["stale submission", { ...details, submissions: [{ ...submission, stale: true }] }],
  ["runtime", { ...details, submissions: [{ ...submission, runtime: { ...runtime, run_id: "old" } }] }],
  ["admission", { ...details, managed_admissions: { a: { ...details.managed_admissions.a, run_id: "old" } } }],
  ["invalid creation time", { ...details, managed_admissions: { a: { ...details.managed_admissions.a, target_created_at: 0 } } }],
  ["missing section", { ...details, sections: ["submissions", "requests"] }],
] as const) test("delivery drops report and related ticket on superseded " + reason, async () => {
  const app = await delivery({ [inspect]: inspected(wrong) })
  expect(app.count("id:report-" + sha256) + app.count("id:delivery-related-0") + app.count("id:delivery-worker-w")).toBe(0)
  expect(app.enabled("id:delivery-ticket-w")).toBe(false)
  expect(app.texts().join("").includes("部分工单未核实")).toBe(true)
  expect(count(app, worker)).toBe(0)
  readOnly(app)
})

test("delivery never uses a missing proof or an unverified review URL as a link", async () => {
  const app = await delivery({ [summary]: { body: { ...progress, delivery_targets: [
    { ...forge, evidence: { 0: { url }, 1: { url: url + "/files" } } }, proof,
  ] } } })
  expect(app.count("id:delivery-change-0") + app.count("id:delivery-related-0")).toBe(0)
  expect(app.texts().join("").includes("example/engine #7")).toBe(true)
  expect(app.shows("text:CI · 未确认")).toBe(true)
  expect(app.shows("text:审阅 · 未确认")).toBe(true)
  readOnly(app)
})

test("delivery withdraws the confirmation along with its host proof at expiry", async () => {
  const app = await delivery({ [summary]: { body: { ...progress, observed_at: "2026-01-01T00:14:58.500Z" } } })
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-cancel")
  await app.waitUntil(() => !app.count("id:delivery-change-0"), { timeout: 4000 })
  expect(app.count("id:link-cancel") + app.count("id:delivery-related-0")).toBe(0)
  expect(app.openedUrls()).toEqual([])
  expect(app.shows("text:CI · 未确认")).toBe(true)
  expect(app.shows("text:审阅 · 未确认")).toBe(true)
})

test("delivery counts a yielded question but never promotes its old execution", async () => {
  const waiting = { ...base, state: "blocked", generation: 1 }
  const app = await delivery({ [board]: { body: rows([waiting]) },
    [inspect]: inspected({ ...details, ticket: waiting, submissions: [],
      requests: [{ ...request, generation: 1, assignment_id: "a" }],
      assignments: [{ ...attempt, state: "stopped", awaiting_request: "r" }] }) })
  expect(app.shows("text:待你处理 · 1")).toBe(true)
  expect(app.count("id:delivery-worker-w")).toBe(0)
  expect(count(app, worker)).toBe(0)
})

test("delivery has an explicit 12-row budget and marks a partial board or incomplete details", async () => {
  const items = Array.from({ length: 15 }, (_, i) => ({ ...card("item" + i), state: "blocked" }))
  const page = rows(items)
  const app = await delivery({ [board]: { body: { ...page, data: { ...page.data,
    counts: { ...page.data.counts, total: 30 } }, next_cursor: { commit: "A", query_hash: "q", offset: 15 },
    truncated: true, omitted_count: 15 } },
    [inspect]: r => {
      const query = JSON.parse(r.body!)
      const t = items.find(item => item.id === query.ids[0])
      return inspected({ ticket: t, requests: [], assignments: [], submissions: [], sections: details.sections })
    } })
  expect(count(app, work + "inspect")).toBe(12)
  expect(app.count("id:delivery-ticket-item12")).toBe(0)
  expect(app.shows("text:只显示已加载工单的顺序。")).toBe(true)
  expect(app.texts().join("").includes("部分工单未核实")).toBe(true)
  await app.press("id:delivery-more")
  await app.waitFor("id:delivery-ticket-item14")
  await app.waitUntil(() => app.enabled("id:delivery-ticket-item14"))
  expect(count(app, work + "inspect")).toBe(15)
  expect(count(app, work + "project-board")).toBe(1)
  expect(count(app, summary)).toBe(1)
  for (const r of app.requests().filter(q => q.url === work + "inspect")) expect(JSON.parse(r.body!).fixed_commit).toBe("A")
  readOnly(app)
})

test("delivery keeps Manager progress when a legacy birth token is null", async () => {
  const app = await delivery({ [manager]: { body: { session: { ...managed, root_mode_birth_token: null } } } })
  expect(count(app, summary)).toBe(1)
  expect(app.count("id:delivery-change-0")).toBe(1)
  readOnly(app)
})

for (const [label, token] of [
  ["empty", ""], ["short", "bad"], ["non-hex", "z".repeat(64)], ["number", 1],
] as const) test("delivery hides the worker link for an invalid birth token · " + label, async () => {
  const app = await delivery({ [worker]: { body: { session: { ...runner, root_mode_birth_token: token } } } })
  expect(count(app, worker)).toBe(1)
  expect(app.count("id:delivery-worker-w")).toBe(0)
  expect(app.count("id:delivery-ticket-w")).toBe(1)
  expect(app.count("id:delivery-change-0")).toBe(1)
  readOnly(app)
})

const workerBirth = "ab".repeat(32)
for (const [label, before, after, allowed] of [
  ["null to omitted", null, undefined, true],
  ["omitted to null", undefined, null, true],
  ["unchanged", workerBirth, workerBirth, true],
  ["added", null, workerBirth, false],
  ["removed", workerBirth, null, false],
  ["replaced", workerBirth, "cd".repeat(32), false],
] as const) test("delivery rechecks the worker birth token on navigation · " + label, async () => {
  let token = before
  const app = await delivery({ [worker]: () => ({ body: { session: { ...runner, root_mode_birth_token: token } } }) })
  token = after
  await app.press("id:delivery-worker-w")
  await app.waitUntil(() => count(app, worker) >= 2 &&
    (app.shows("text:Selected one") || !app.count("id:delivery-worker-w")))
  expect(count(app, worker)).toBe(2)
  expect(app.shows("text:Selected one")).toBe(allowed)
  readOnly(app)
})

for (const [label, session] of [
  ["creation", { ...runner, created_at: "2026-01-01T10:00:00Z" }],
  ["project", { ...runner, project_id: "p2" }],
  ["kind", { ...runner, kind: "child" }],
] as const) test("delivery rechecks worker " + label + " on navigation", async () => {
  let changed = false
  const app = await delivery({ [worker]: () => ({ body: { session: changed ? session : runner } }) })
  changed = true
  await app.press("id:delivery-worker-w")
  await app.waitUntil(() => count(app, worker) >= 2 && !app.count("id:delivery-worker-w"))
  expect(app.shows("text:Selected one")).toBe(false)
  readOnly(app)
})

test("delivery rejects a mismatched report digest", async () => {
  const app = await delivery({ [artifact]: { body: "tampered" } })
  await app.press("id:report-" + sha256)
  await app.waitUntil(() => count(app, artifact) === 1 && app.enabled("id:report-" + sha256))
  expect(app.count("id:worker-report")).toBe(0)
  expect(app.texts().join("").includes("tampered")).toBe(false)
  readOnly(app)
})

test("delivery revokes the board after a direct artifact refusal", async () => {
  const app = await delivery({ [artifact]: { status: 403, body: "secret detail" } })
  await app.press("id:report-" + sha256)
  await app.waitUntil(() => !app.count("id:delivery-ready"))
  expect(app.count("id:delivery-change-0") + app.count("id:work-delivery")).toBe(0)
  expect(app.texts().join("").includes("secret detail")).toBe(false)
  readOnly(app)
})

test("delivery refuses late evidence from the previous account at the same URL", async () => {
  const app = await launch({ [summary]: { delay: 700, body: progress } })
  await app.press("id:work-delivery")
  await app.waitUntil(() => count(app, summary) > 0)
  await app.press("id:replace-login")
  await app.waitFor("text:Login 1")
  await app.wait(800)
  expect(app.count("id:work-delivery") + app.count("id:delivery-ready")).toBe(0)
  expect(app.texts().join("").includes("example/engine")).toBe(false)
  expect(app.count("id:project-reconnect")).toBe(1)
})

for (const [locale, tab, heading] of [
  ["zh-CN", "交付", "已跟踪的变更"], ["en-US", "Delivery", "Tracked changes"],
  ["zh-TW", "交付", "已追蹤的變更"], ["ja-JP", "納品", "追跡中の変更"],
  ["fr-FR", "Livraison", "Modifications suivies"], ["hi-IN", "डिलीवरी", "ट्रैक किए गए बदलाव"],
]) test("compact delivery keeps the board and its links readable in " + locale, async () => {
  const app = await delivery({}, locale, 360)
  expect(app.accessibility("id:work-delivery")?.label).toBe(tab)
  expect(app.shows("text:" + heading)).toBe(true)
  for (const id of ["work-list", "work-delivery", "delivery-change-0", "delivery-ticket-w", "delivery-worker-w"]) {
    const box = app.layout("id:" + id)!
    if (!box || box.x < 0 || box.width <= 0 || box.x + box.width > 360.5) throw Error(id + " " + JSON.stringify(box))
  }
  readOnly(app)
})

test("opening a verified change requires confirmation and a fresh proof for the same revision", async () => {
  let changed = false
  const app = await delivery({ [summary]: () => ({ body: changed ? { ...progress, delivery_targets: [
    { ...forge, request: { ...forge.request, head: "f".repeat(40) } }] } : progress }) })
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-external")
  expect(app.openedUrls()).toEqual([])
  changed = true
  await app.press("id:link-external")
  await app.waitUntil(() => count(app, summary) === 2 && app.enabled("id:link-external"))
  expect(app.openedUrls()).toEqual([])
  await app.press("id:link-cancel")
  changed = false
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-external")
  await app.press("id:link-external")
  await app.waitUntil(() => app.openedUrls().length === 1)
  expect(app.openedUrls()).toEqual([url])
  expect(count(app, summary)).toBe(3)
  readOnly(app)
})

for (const [field, replacement] of [
  ["revision", { delivery_v3: { ...forge.request.delivery_v3, revision: 2 } }],
  ["identity", { delivery_v3: { ...forge.request.delivery_v3, id: "different" } }],
  ["checkout", { checkout: "/another" }],
  ["conditions", { conditions: [{ kind: "pr_merged", target: "7" }, forge.request.conditions[1]] }],
  ["background", { delivery_v3: { ...forge.request.delivery_v3, background: true } }],
] as const) test("delivery confirmation rejects changes to " + field + " at the same URL, task and head", async () => {
  let changed = false
  const app = await delivery({ [summary]: () => ({ body: changed ? { ...progress, delivery_targets: [
    { ...forge, request: { ...forge.request, ...replacement } }, proof,
  ] } : progress }) })
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-external")
  changed = true
  await app.press("id:link-external")
  await app.waitUntil(() => count(app, summary) > 1 &&
    (app.openedUrls().length > 0 || !!app.count("id:link-external") && app.enabled("id:link-external")))
  expect(app.openedUrls()).toEqual([])
  expect(app.count("id:delivery-ready")).toBe(1)
  readOnly(app)
})

test("delivery confirmation fails closed when the refreshed proof becomes ambiguous", async () => {
  let duplicate = false
  const app = await delivery({ [summary]: () => ({ body: duplicate
    ? { ...progress, delivery_targets: [forge, proof, forge] } : progress }) })
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-external")
  duplicate = true
  await app.press("id:link-external")
  await app.waitUntil(() => count(app, summary) > 1 &&
    (app.openedUrls().length > 0 || !!app.count("id:link-external") && app.enabled("id:link-external")))
  expect(app.openedUrls()).toEqual([])
  readOnly(app)
})

for (const legacy of [false, true]) test("delivery confirmation accepts new observations of the same " +
  (legacy ? "legacy" : "versioned") + " requirement", async () => {
  let fresh = false
  const request = legacy ? { ...forge.request, delivery_v3: undefined } : forge.request
  const app = await delivery({ [summary]: () => ({ body: { ...progress, delivery_targets: [
    { ...forge, request, observations: fresh ? ["satisfied", "pending"] : forge.observations }, proof,
  ] } }) })
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-external")
  fresh = true
  await app.press("id:link-external")
  await app.waitUntil(() => app.openedUrls().length > 0)
  expect(count(app, summary)).toBe(2)
  expect(app.openedUrls()).toEqual([url])
  readOnly(app)
})

for (const step of ["report scope", "report inspection", "change scope", "manager", "summary"]) {
  for (const status of [200, 403, 503]) {
    test("dismissed link retains the board outcome · " + step + " · " + status, async () => {
      const fromReport = step.startsWith("report")
      let release!: () => void, verifying = false, waiting = false, returned = false
      const gate = new Promise<void>(resolve => { release = resolve })
      async function reply(at: string, body: object) {
        if (!verifying || step !== at) return { body }
        waiting = true
        await gate
        returned = true
        return { status, body }
      }
      const app = await delivery({
        [work + "scope"]: () => reply(fromReport ? "report scope" : "change scope", scope),
        [inspect]: () => reply("report inspection", inspected(details).body),
        [manager]: () => reply("manager", { session: managed }),
        [summary]: () => reply("summary", progress),
      })
      if (fromReport) {
        await app.press("id:report-" + sha256)
        await app.waitFor("id:report-link-0")
      }
      await app.press(fromReport ? "id:report-link-0" : "id:delivery-change-0")
      await app.waitFor("id:link-external")
      let issued = 0
      try {
        verifying = true
        await app.press("id:link-external")
        await app.waitUntil(() => waiting)
        await app.keyboard.press("escape")
        await app.waitUntil(() => !app.shows("id:link-external"))
        issued = app.requests().length
      } finally { release() }
      await app.waitUntil(() => returned)
      if (status === 403) await app.waitUntil(() => !app.count("id:delivery-ready"))
      else await app.wait(160)
      expect(app.count("id:delivery-ready")).toBe(status === 403 ? 0 : 1)
      expect(app.count("id:worker-report")).toBe(status === 403 || !fromReport ? 0 : 1)
      expect(app.openedUrls()).toEqual([])
      expect(app.requests().length).toBe(issued)
      readOnly(app)
    })
  }
}

test("a denied Worker report link strips the page instead of opening the URL", async () => {
  let deny = false
  const app = await delivery({ [work + "scope"]: () => deny ? { status: 403 } : { body: scope } })
  await app.press("id:report-" + sha256)
  await app.waitFor("id:report-link-0")
  await app.press("id:report-link-0")
  await app.waitFor("id:link-external")
  deny = true
  await app.press("id:link-external")
  await app.waitUntil(() => !app.count("id:link-external"))
  expect(app.count("id:delivery-ready") + app.count("id:worker-report")).toBe(0)
  expect(app.openedUrls()).toEqual([])
  readOnly(app)
})

for (const entry of ["worker", "report", "proof"]) test("disabled delivery scope clears the board on " + entry, async () => {
  const off = { available: false, readable: false, mutation_enabled: false, dispatch_enabled: false,
    availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } }
  let disabled = false
  const app = await delivery({ [work + "scope"]: () => ({ body: disabled ? off : scope }) })
  await app.press("id:report-" + sha256)
  await app.waitFor("id:worker-report")
  const before = count(app, work + "scope")
  disabled = true
  if (entry === "worker") await app.press("id:delivery-worker-w")
  else {
    await app.press(entry === "proof" ? "id:delivery-change-0" : "id:report-link-0")
    await app.waitFor("id:link-external")
    await app.press("id:link-external")
  }
  const action = entry === "worker" ? "id:delivery-worker-w" : "id:link-external"
  await app.waitUntil(() => count(app, work + "scope") > before && (!app.count(action) || app.enabled(action)))
  expect(app.count("id:worker-report") + app.count("id:delivery-ready") +
    app.count("id:work-delivery") + app.count("id:link-external")).toBe(0)
  expect(app.shows("text:Selected one")).toBe(false)
  expect(app.openedUrls()).toEqual([])
  readOnly(app)
})

test("a temporary delivery scope error leaves verified read-only work accessible for retry", async () => {
  let down = false
  const app = await delivery({ [work + "scope"]: () => down ? { status: 503 } :
    { body: { ...scope, mutation_enabled: false, dispatch_enabled: false } } })
  await app.press("id:report-" + sha256)
  await app.waitFor("id:worker-report")
  await app.press("id:delivery-change-0")
  await app.waitFor("id:link-external")
  const before = count(app, work + "scope")
  down = true
  await app.press("id:link-external")
  await app.waitUntil(() => count(app, work + "scope") > before && app.enabled("id:link-external"))
  expect(app.openedUrls()).toEqual([])
  expect(app.count("id:worker-report") + app.count("id:delivery-ready")).toBe(2)
  down = false
  await app.press("id:link-external")
  await app.waitUntil(() => app.openedUrls().length > 0)
  expect(app.openedUrls()).toEqual([url])
  readOnly(app)
})

test("delivery returns keyboard focus to the ticket and preserves board mode on back", async () => {
  const app = await delivery()
  await app.press("id:delivery-ticket-w")
  await app.waitFor("id:work-back")
  await app.waitUntil(() => app.enabled("id:work-back"))
  await app.press("id:work-back")
  await app.waitFor("id:delivery-ready")
  await app.wait(140)
  await app.keyboard.press("enter")
  await app.waitFor("id:work-back")
  expect(app.texts().join("").includes("整理流程")).toBe(true)
  readOnly(app)
})

for (const change of ["search", "clear", "status", "leave", "matching search"])
  test("delivery navigation intent expires after " + change, async () => {
    const session = change === "search" || change === "leave"
    let clicked = false
    const app = await delivery({
      [worker]: () => ({ delay: session && clicked ? 800 : 0, body: { session: runner } }),
      [manifest]: () => ({ delay: !session && clicked ? 800 : 0, body: project }),
    })
    const route = session ? worker : manifest
    const before = count(app, route), scopes = count(app, work + "scope")
    clicked = true
    await app.press(session ? "id:delivery-worker-w" : "id:delivery-ticket-w")
    await app.waitUntil(() => count(app, route) > before)
    if (change === "status") {
      await app.press("id:work-state")
      await app.press("role:option[已验收]")
    } else if (change === "leave") await app.press("id:work-list")
    else {
      await app.type("id:work-search", change === "matching search" ? "Ship" : "not-on-this-board")
      if (change === "clear") await app.clear("id:work-search")
    }
    await app.wait(900)
    expect(app.shows("text:Selected one")).toBe(false)
    expect(app.count("id:work-back")).toBe(0)
    expect(app.count("id:delivery-ticket-w")).toBe(change === "clear" || change === "matching search" ? 1 : 0)
    if (!session) expect(count(app, work + "scope")).toBe(scopes)
    readOnly(app)
  })

test("a new delivery navigation intent can follow an already filtered dependency", async () => {
  let clicked = false
  const app = await delivery({ [worker]: () => ({ delay: clicked ? 850 : 0, body: { session: runner } }) })
  clicked = true
  await app.press("id:delivery-worker-w")
  await app.waitUntil(() => count(app, worker) >= 2)
  await app.type("id:work-search", "next")
  await app.waitUntil(() => !app.count("id:delivery-ticket-w"))
  expect(app.enabled("id:delivery-dep-next-0")).toBe(true)
  await app.press("id:delivery-dep-next-0")
  await app.waitFor("id:work-back")
  await app.wait(900)
  expect(app.shows("text:Selected one")).toBe(false)
  expect(app.texts().join("").includes("整理流程")).toBe(true)
  readOnly(app)
})

// A local filter removes a ticket row without replacing the shared board.
// Delay one response until the control disappears. Its outcome can still
// retire this board, but an old action must not start another request.
for (const step of ["owner", "manifest", "scope", "inspection", "file owner", "artifact", "disabled scope"]) {
  for (const denied of [true, false]) {
    if (!denied && step === "disabled scope") continue
    test("filtering a pending report row · " + step + " · denied " + denied, async () => {
      let release!: () => void, reading = false, waiting = false, returned = false, checks = 0
      const gate = new Promise<void>(resolve => { release = resolve })
      async function reply(point: string, body: object | string) {
        if (!reading || step !== point) return { body }
        waiting = true
        await gate
        returned = true
        if (point === "disabled scope") return { body: { available: false, readable: false,
          mutation_enabled: false, dispatch_enabled: false,
          availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } } }
        if (denied) return { status: point === "inspection" ? 401 : 403 }
        return { body }
      }
      const app = await delivery({
        [api + "bootstrap"]: () => reply(reading && ++checks === 2 ? "file owner" : "owner", openAccess),
        [manifest]: () => reply("manifest", project),
        [work + "scope"]: () => reply(step === "disabled scope" ? step : "scope", scope),
        [inspect]: () => reply("inspection", inspected(details).body),
        [artifact]: () => reply("artifact", report),
      })
      reading = true
      let before = 0
      try {
        await app.press("id:report-" + sha256)
        await app.waitUntil(() => waiting)
        await app.type("id:work-search", "next")
        await app.waitUntil(() => !app.count("id:delivery-ticket-w") && !app.count("id:report-" + sha256))
        before = app.requests().length
      } finally { release() }
      await app.waitUntil(() => returned)
      if (denied) await app.waitUntil(() => !app.count("id:work-delivery"))
      else {
        await app.wait(150)
        expect(app.requests().length).toBe(before)
      }
      const active = denied ? 0 : 1
      expect(app.count("id:delivery-ready")).toBe(active)
      expect(app.count("id:delivery-ticket-next")).toBe(active)
      expect(app.count("id:delivery-change-0")).toBe(active)
      expect(app.count("id:worker-report")).toBe(0)
      expect(app.openedUrls()).toEqual([])
      readOnly(app)
    })
  }
}

for (const reason of ["temporary error", "replaced board"]) {
  test("a report response never hides unrelated rows · " + reason, async () => {
    const refresh = reason === "replaced board"
    let release!: () => void, reading = false, returned = false
    const gate = new Promise<void>(resolve => { release = resolve })
    const app = await delivery({
      [board]: () => ({ body: rows(reading && refresh ? [card("reloaded")] : [delivered, card("next", "w")]) }),
      [artifact]: async () => {
        reading = true
        await gate
        returned = true
        return { status: refresh ? 403 : 503 }
      },
    })
    try {
      await app.press("id:report-" + sha256)
      await app.waitUntil(() => reading)
      if (refresh) {
        await app.press("id:work-refresh")
        await app.waitFor("id:delivery-ticket-reloaded")
      } else {
        await app.type("id:work-search", "next")
        await app.waitUntil(() => !app.count("id:delivery-ticket-w"))
      }
    } finally { release() }
    await app.waitUntil(() => returned)
    await app.wait(150)
    expect(app.count("id:delivery-ready")).toBe(1)
    expect(app.count(refresh ? "id:delivery-ticket-reloaded" : "id:delivery-ticket-next")).toBe(1)
    expect(app.count("id:worker-report")).toBe(0)
    readOnly(app)
  })
}

test("a superseded delivery navigation intent cannot hide a same-visit access denial", async () => {
  let denied = false
  const app = await delivery({ [worker]: () => denied ? { status: 403, delay: 720 } : { body: { session: runner } } })
  denied = true
  await app.press("id:delivery-worker-w")
  await app.waitUntil(() => count(app, worker) >= 2)
  await app.type("id:work-search", "next")
  await app.waitUntil(() => !app.count("id:delivery-ticket-w"))
  await app.waitUntil(() => !app.count("id:work-delivery"))
  expect(app.count("id:delivery-ready")).toBe(0)
  expect(app.shows("text:Selected one")).toBe(false)
  readOnly(app)
})

test("delivery navigation intent restores focus to the same ticket when tracked changes reorder", async () => {
  const second = { ...delivered, id: "b", current_submission: "other-submission",
    contract: { ...delivered.contract, title: "Other", objective: "Another objective" } }
  const other = { ...details, ticket: second, submissions: [{ ...submission, id: second.current_submission, work_id: second.id }],
    assignments: [{ ...attempt, work_id: second.id }] }
  const ref = { url: "https://github.com/example/engine/pull/8" }
  const another = { ...forge, request: { ...forge.request, delivery_task: "other",
    conditions: forge.request.conditions.map(c => ({ ...c, target: "8" })) }, evidence: { 0: ref, 1: ref } }
  const evidence = { ...proof, request: { ...proof.request, delivery_task: "other",
    delivery_v3: { ...proof.request.delivery_v3, source: { ...proof.request.delivery_v3.source, submission: second.current_submission } },
    conditions: [{ kind: "report_passed", target: second.id }] } }
  let reorder = false
  const app = await delivery({ [board]: { body: rows([delivered, second]) },
    [summary]: () => ({ body: { ...progress, delivery_targets: reorder
      ? [another, evidence, forge, proof] : [forge, proof, another, evidence] } }),
    [inspect]: r => inspected(JSON.parse(r.body!).ids[0] === second.id ? other : details) })
  expect(app.accessibility("id:delivery-related-0")?.label).toBe("Ship · w")
  await app.press("id:delivery-related-0")
  await app.waitFor("id:work-back")
  await app.waitUntil(() => app.enabled("id:work-back"))
  reorder = true
  await app.press("id:work-back")
  await app.waitFor("id:delivery-ready")
  await app.wait(160)
  expect(app.accessibility("id:delivery-related-0")?.label).toBe("Other · b")
  await app.keyboard.press("enter")
  await app.waitFor("id:work-back")
  expect(app.texts().join("").includes("整理流程")).toBe(true)
  readOnly(app)
})

test("an inspection can retry after a temporary failure without reissuing writes or switching the project", async () => {
  let down = true
  const app = await delivery({ [inspect]: () => down ? { status: 503, body: "secret" } : inspected(details) })
  expect(app.enabled("id:delivery-ticket-w")).toBe(false)
  expect(app.count("id:delivery-related-0")).toBe(0)
  expect(app.texts().join("").includes("secret")).toBe(false)
  down = false
  await app.press("id:delivery-retry")
  await app.waitFor("id:delivery-worker-w")
  expect(app.count("id:delivery-related-0")).toBe(1)
  expect(count(app, work + "project-board")).toBe(1)
  readOnly(app)
})

test("a direct inspect denial cancels sibling reads and late results cannot restore access", async () => {
  const app = await launch({ [inspect]: { status: 403, delay: 40 }, [summary]: { body: progress, delay: 510 } })
  await app.press("id:work-delivery")
  await app.waitUntil(() => count(app, work + "inspect") > 0 && !app.count("id:work-delivery"))
  await app.wait(550)
  expect(app.texts().join("").includes("example/engine")).toBe(false)
  expect(app.count("id:delivery-ready") + app.count("id:ticket-w")).toBe(0)
  readOnly(app)
})

for (const stage of ["project", "snapshot", "scope", "worker"] as const)
  test("worker navigation never crosses a change of " + stage, async () => {
    let changed = false
    const app = await delivery({
      [manifest]: () => ({ body: changed && stage === "project" ? { ...project, created_at } : project }),
      [work + "scope"]: () => ({ body: !changed ? scope : stage === "scope"
        ? { ...scope, binding: { ...scope.binding, binding_revision: 2 } }
        : stage === "snapshot" ? { ...scope, overview: { ...scope.overview, snapshot: { ...envelope.snapshot, seq: 5 } } } : scope }),
      [worker]: () => ({ body: { session: changed && stage === "worker" ? { ...runner, root_mode_birth_token: "different" } : runner } }),
    })
    changed = true
    await app.press("id:delivery-worker-w")
    await app.waitUntil(() => !app.count("id:delivery-worker-w"))
    expect(app.shows("text:Selected one")).toBe(false)
    readOnly(app)
  })

test("a Manager workbench without owner access or with only execution binding does not offer delivery", async () => {
  const app = await launch({ [manifest]: { body: { ...project, project_manager_session_id: "different" } } })
  expect(app.count("id:work-delivery")).toBe(0)
  await app.press("id:owner")
  await app.waitUntil(() => !app.count("id:work-list"))
  expect(count(app, summary)).toBe(0)
  readOnly(app)
})

test("the Projects entry opens the same read-only board and never creates a missing Manager", async () => {
  const manifestWithoutManager = { ...project, project_manager_session_id: undefined }
  const app = await start({ [api + "projects"]: { body: { projects: [manifestWithoutManager] } },
    [manifest]: { body: manifestWithoutManager }, [manifest + "/session-categories"]: { body: { categories: [] } },
    [board]: { body: rows([delivered]) }, [inspect]: inspected(details), [trees]: { body: paths },
    [work + "scope"]: { body: { ...scope, mutation_enabled: false, dispatch_enabled: false } },
  }, "zh-CN", 680, "./ProjectsFixture.tsx")
  await app.waitFor("id:project-tab-work")
  await app.waitUntil(() => app.enabled("id:project-tab-work"))
  await app.press("id:project-tab-work")
  await app.waitFor("id:work-delivery")
  await app.waitUntil(() => app.enabled("id:work-delivery"))
  await app.press("id:work-delivery")
  await app.waitFor("id:delivery-ready")
  expect(count(app, summary)).toBe(0)
  await app.press("id:delivery-worker-w")
  await app.waitFor("text:chat one")
  readOnly(app)
})

test("a changed report selection is rejected before any artifact is read", async () => {
  let changed = false
  const app = await delivery({ [inspect]: () => inspected(!changed ? details :
    { ...details, submissions: [{ ...submission, artifacts: [] }] }) })
  changed = true
  await app.press("id:report-" + sha256)
  await app.waitUntil(() => count(app, artifact) > 0 || count(app, work + "inspect") === 2)
  expect(count(app, artifact)).toBe(0)
  await app.waitUntil(() => !app.count("id:report-" + sha256) || app.enabled("id:report-" + sha256))
  expect(app.count("id:worker-report")).toBe(0)
  readOnly(app)
})

test("expanded delivery returns to a later item without starting more than 12 inspections", async () => {
  const items = Array.from({ length: 25 }, (_, i) => ({ ...card("row" + i), state: "blocked" }))
  const app = await delivery({ [board]: { body: rows(items) }, [inspect]: r => {
    const query = JSON.parse(r.body!)
    const t = items.find(item => item.id === query.ids[0])
    return inspected({ ticket: t, requests: [], assignments: [], submissions: [], sections: details.sections })
  } })
  await app.press("id:delivery-more")
  await app.waitFor("id:delivery-ticket-row23")
  const left = app.accessibility("id:delivery-more")?.label
  await app.press("id:delivery-ticket-row23")
  await app.waitFor("id:work-back")
  await app.waitUntil(() => app.enabled("id:work-back"))
  const before = count(app, work + "inspect")
  await app.press("id:work-back")
  await app.waitFor("id:delivery-ready")
  expect(app.enabled("id:delivery-ticket-row23")).toBe(true)
  expect(count(app, work + "inspect") - before).toBeLessThanOrEqual(12)
  expect(left).toBe("显示更多 · 还剩 1 项")
  readOnly(app)
})

test("delivery uses authoritative decisions even if the legacy fallback would infer acceptance", async () => {
  const action = { target_id: "w", target_kind: "ticket", action: "accept", responsible: "user", revision: 2,
    reason: "not_owner", allowed: false, display: "accept" }
  const app = await delivery({ [board]: { body: { ...rows([delivered]), scoped_actions_v2: { w: [action] } } } })
  expect(app.shows("text:待你处理 · 0")).toBe(true)
  expect(app.shows("text:待你处理")).toBe(false)
  readOnly(app)
})

test("delivery never recovers a historical runtime as an active Worker after a Host restart", async () => {
  const current = { ...base, generation: 1, state: "active", active_assignment: "a" }
  const app = await delivery({ [board]: { body: rows([current]) },
    [inspect]: inspected({ ...details, ticket: current, assignments: [{ ...attempt, state: "running" }], submissions: [] }) })
  expect(count(app, worker)).toBe(0)
  expect(app.count("id:delivery-worker-w")).toBe(0)
  expect(app.enabled("id:delivery-ticket-w")).toBe(false)
  readOnly(app)
})

test("an additional wave cannot invalidate the link from a verified change back to its ticket", async () => {
  const app = await delivery({ [board]: { body: rows([delivered, ...Array.from({ length: 12 }, (_, i) => card("next" + i))]) } })
  await app.press("id:delivery-more")
  await app.waitFor("id:delivery-ticket-next11")
  await app.press("id:delivery-related-0")
  await app.waitUntil(() => !!app.count("id:work-back"), { timeout: 1800 })
  readOnly(app)
})

test("local delivery search finds a loaded ticket beyond the first 12 without an automatic inspection", async () => {
  const late = { ...card("last-ticket"), state: "blocked" }
  const app = await delivery({ [board]: { body: rows([...Array.from({ length: 14 }, (_, i) => card("item" + i)), late]) },
    [inspect]: inspected({ ticket: late, requests: [], assignments: [], submissions: [], sections: details.sections }) })
  await app.type("id:work-search", "last-ticket")
  expect(app.count("id:delivery-ticket-last-ticket")).toBe(1)
  expect(count(app, work + "inspect")).toBe(0)
  await app.press("id:delivery-check")
  await app.waitUntil(() => app.enabled("id:delivery-ticket-last-ticket"))
  expect(count(app, work + "inspect")).toBe(1)
  readOnly(app)
})

test("leaving delivery cancels pending reads with no more than three concurrent requests", async () => {
  const app = await launch({ [board]: { body: rows(Array.from({ length: 100 }, (_, i) => ({
    ...card("todo" + i), state: "blocked" }))) }, [inspect]: { status: 503, delay: 920 } })
  await app.press("id:work-delivery")
  await app.waitUntil(() => count(app, work + "inspect") >= 3)
  expect(count(app, work + "inspect")).toBe(3)
  await app.press("id:work-list")
  await app.wait(1000)
  expect(count(app, work + "inspect")).toBe(3)
  expect(app.count("id:delivery-ready")).toBe(0)
  readOnly(app)
})

test("delivery with an old scope cannot publish the previous actor's inspection after refresh", async () => {
  let old = true
  const app = await launch({ [board]: () => ({ body: rows(old ? [delivered] : [card("reloaded")]) }),
    [inspect]: { ...inspected(details), delay: 950 }, [summary]: () => ({ body: old ? progress : { ...progress, delivery_targets: [] } }) })
  await app.press("id:work-delivery")
  await app.waitUntil(() => count(app, work + "inspect") > 0)
  old = false
  await app.press("id:work-refresh")
  await app.waitFor("id:delivery-ticket-reloaded")
  await app.wait(1100)
  expect(app.count("id:delivery-ticket-w") + app.count("id:delivery-worker-w")).toBe(0)
  expect(app.texts().join("").includes("example/engine")).toBe(false)
  readOnly(app)
})
