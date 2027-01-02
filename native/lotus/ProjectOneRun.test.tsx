import { expect, open, test, type App, type OpenOptions } from "nsh/test"
import { request as question } from "./ProjectParityNetwork"

type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const api = "http://127.0.0.1:19321/api/v1/", work = api + "tickets/"
const bootstrap = api + "bootstrap", manifest = api + "projects/p1", scope = work + "scope"
const board = "POST " + work + "project-board", inspect = "POST " + work + "inspect"
const dispatch = "POST " + work + "project-run"
const owner = {
  schema_version: 1, server: { product: "bamboo" }, api: { canonical_base_path: "/api/v1" },
  auth: { password_enabled: false, device_auth_enabled: false, policy: "open", request_state: "local_bypass" },
}
const project = { id: "p1", name: "Lotus", project_manager_session_id: "manager", status: "active",
  revision: 3, project_path: "/repo", created_at: "2026-01-01T00:00:00Z" }
const snapshot = { commit: "A", seq: 24, authority_epoch: 5 }
const envelope = { snapshot, coverage: "complete", index_seq: 24, truncated: false, omitted_count: 0, next_cursor: null }
const binding = { scope_id: "scope", binding_revision: 1, supervisor_session_id: "bamboo-default-supervisor" }
const status = { binding, available: true, readable: true, mutation_enabled: true, dispatch_enabled: true,
  health: "writable", capabilities: { ticket_scope_v1: true }, overview: { ...envelope, data: { work_count: 1 } } }
const ticket = {
  id: "w", kind: "work", scope_id: "scope", state: "ready", generation: 0, record_revision: 7, contract_revision: 1,
  active_assignment: null, current_submission: null, archived: false,
  contract: { title: "Release notes", objective: "Summarize changes", constraints: [], acceptance: ["Check titles"] },
}
const page = { ...envelope, project_run_v1: true, owner_actions: { w: ["start"] }, data: {
  project_id: "p1", rows: [{ ticket, stage: "todo" }],
  counts: { doing: 0, done: 0, todo: 1, total: 1, testing: 0, cancelled: 0, blocked: 0 },
} }
const details = { ticket, assignments: [], submissions: [], requests: [], sections: ["assignments", "requests", "submissions"] }
const target = { project_id: "p1", work_id: "w", scope_id: "scope", record_revision: 7, authority_epoch: 5 }
const tree = { worktree: "/repo/one", branch: "preview", head: "a".repeat(40) }
const other = { worktree: "/repo/two", branch: "stable", head: "b".repeat(40) }
const offer = { target, project_revision: 3, worktrees: [tree], sections: [], coding_available: true }
const receipt = (operation_id: string) => ({ operation_id, work_id: "w", assignment_id: "a", errors: [],
  status: "accepted_for_dispatch" })
const start = "id:work-start", treePicker = "id:work-tree", coding = "id:work-coding", confirm = "id:confirm"
const codingLabel = "确认并开始编码"
const calls = (app: App) => app.requests().filter(r => r.method + " " + r.url === dispatch).map(r => JSON.parse(r.body!))
const sent = (app: App) => calls(app).filter(r => !!r.start)

async function launch(extra: Routes = {}, locale = "zh-CN", width = 780) {
  const app = await open("./ProjectOneRunFixture.tsx", {
    platform: "macos", height: 840, width, storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [bootstrap]: { body: owner }, [manifest]: { body: project }, [scope]: { body: status },
      [api + "sessions/manager"]: { body: { session: { id: "manager", kind: "root", project_id: "p1", created_at: "2026-01-02T00:00:00Z" } } },
      [board]: { body: page }, [inspect]: { body: { ...envelope, data: [details] } },
      [dispatch]: r => {
        const { start } = JSON.parse(r.body!)
        return { body: start ? receipt(start.operation_id) : offer }
      },
      ...extra,
    },
  })
  await ready(app)
  return app
}

async function ready(app: App) {
  await app.waitFor("id:work-back")
  await app.waitUntil(() => app.enabled("id:work-back"))
}
async function prepare(app: App) {
  await app.press(start)
  await app.waitFor(treePicker)
}
async function choose(app: App) {
  await prepare(app)
  expect(app.count(coding)).toBe(1)
  expect(app.accessibility(confirm)?.label).not.toBe(codingLabel)
  await app.press(coding)
  expect(app.accessibility(confirm)?.label).toBe(codingLabel)
}

test("coding is optional and separate from preparing, cancelling and a normal run", async () => {
  const app = await launch()
  await choose(app)
  expect(app.count("text:项目 p1 · 版本 3 / 工单 w · 版本 7")).toBe(1)
  expect(app.count("text:" + tree.head)).toBe(1)
  expect(app.count("text:" + tree.branch)).toBe(1)
  expect(app.texts()).toContain(tree.worktree)
  expect(calls(app)).toEqual([{ target }])
  await app.keyboard.press("escape")
  await app.waitUntil(() => !app.count(treePicker))
  await prepare(app)
  expect(app.accessibility(confirm)?.label).toBe("启动执行")
  await app.press(confirm)
  await app.waitFor("text:已提交执行请求")
  expect(sent(app)).toEqual([{ target, start: { operation_id: sent(app)[0].start.operation_id,
    project_revision: 3, section_id: null, ...tree } }])
})

test("only one explicit coding confirmation includes host permission and rechecks the selection", async () => {
  const app = await launch()
  await choose(app)
  await app.press(confirm)
  await app.waitFor("text:已提交执行请求")
  const id = sent(app)[0].start.operation_id
  expect(!!id).toBe(true)
  expect(calls(app)).toEqual([{ target }, { target }, { target, start: {
    project_revision: 3, operation_id: id, section_id: null, ...tree, coding: "allow_host_commands",
  } }])
})

for (const invalid of [{ coding_available: "true" }, { worktrees: [tree, { ...tree, head: other.head }] }]) {
  test("a malformed run offer cannot be confirmed " + Object.keys(invalid)[0], async () => {
    const app = await launch({ [dispatch]: { body: { ...offer, ...invalid } } })
    await app.press(start)
    await app.waitUntil(() => !!(app.count("id:work-error") || app.count(treePicker)))
    expect(app.count("id:work-error")).toBe(1)
    expect(app.count(coding) + app.count(confirm)).toBe(0)
    expect(sent(app)).toEqual([])
  })
}

async function pick(app: App, id: string, label: string) {
  await app.press(id)
  await app.press("role:option[" + label + "]")
}

for (const coding_available of [false, undefined]) {
  test("legacy run stays unchanged with coding_available=" + coding_available, async () => {
    const app = await launch({
      [dispatch]: r => {
        const { start } = JSON.parse(r.body!)
        return { body: start ? receipt(start.operation_id) : { ...offer, coding_available } }
      },
    })
    await prepare(app)
    expect(app.count(coding)).toBe(0)
    await pick(app, treePicker, "preview · /repo/one")
    expect(app.count(coding)).toBe(0)
    await app.press(confirm)
    await app.waitFor("text:已提交执行请求")
    expect(calls(app)).toEqual([{ target }, { target, start: { operation_id: sent(app)[0].start.operation_id,
      project_revision: 3, section_id: null, ...tree } }])
  })
}

test("changing either the checkout or the section discards the one-run decision", async () => {
  const options = { ...offer, worktrees: [tree, other], sections: [{ id: "one", name: "Docs" }, { id: "two", name: "UX" }] }
  const app = await launch({
    [dispatch]: r => {
      const { start } = JSON.parse(r.body!)
      return { body: start ? receipt(start.operation_id) : options }
    },
  })
  await prepare(app)
  expect(app.count(coding)).toBe(0)
  await pick(app, treePicker, "preview · /repo/one")
  expect(app.enabled(confirm)).toBe(false)
  await pick(app, "id:work-section", "Docs")
  await app.press(coding)
  expect(app.accessibility(confirm)?.label).toBe(codingLabel)
  await pick(app, "id:work-section", "UX")
  expect(app.accessibility(confirm)?.label).toBe("启动执行")
  await app.press(coding)
  await pick(app, treePicker, "stable · /repo/two")
  expect(app.accessibility(confirm)?.label).toBe("启动执行")
  expect(app.count("text:" + other.head)).toBe(1)
  await app.press(confirm)
  await app.waitFor("text:已提交执行请求")
  expect(sent(app)).toEqual([{ target, start: { operation_id: sent(app)[0].start.operation_id,
    project_revision: 3, section_id: "two", ...other } }])
})

const uncertain = "text:派工结果尚未确认。请先查看执行记录，再决定是否重试。"
async function reopen(app: App) {
  await app.press("id:panel")
  await app.waitUntil(() => !app.count("id:work-refresh"))
  await app.press("id:panel")
  await ready(app)
}

for (const change of ["same", "head", "tree", "login"]) {
  test("an uncertain run keeps only the retry identity on reopening, change=" + change, async () => {
    let checkout = tree
    const app = await launch({
      [dispatch]: r => JSON.parse(r.body!).start ? { status: 503, delay: 300 } : { body: { ...offer, worktrees: [checkout] } },
    })
    await choose(app)
    await app.press(confirm)
    await app.waitFor(uncertain)
    expect(sent(app).length).toBe(1)
    if (change === "head") checkout = { ...tree, head: other.head }
    if (change === "tree") checkout = other
    if (change === "login") {
      await app.press("id:login")
      await app.waitFor("text:online 1")
    }
    await reopen(app)
    await choose(app)
    expect(sent(app).length).toBe(1)
    await app.press(confirm)
    await app.waitFor(uncertain)
    const attempts = sent(app)
    expect(attempts.length).toBe(2)
    expect(attempts[0].start.operation_id === attempts[1].start.operation_id).toBe(change === "same")
  })
}

for (const interruption of ["stream", "login", "panel"]) {
  test("a slow preflight cannot dispatch after leaving or returning, " + interruption, async () => {
    const app = await launch({
      [dispatch]: r => ({ body: offer, delay: JSON.parse(r.body!).start ? 0 : 1350 }),
    })
    await choose(app)
    await app.press(confirm)
    await app.waitUntil(() => calls(app).length === 2)
    await app.press("id:" + interruption)
    if (interruption === "stream") {
      await app.waitFor("text:offline 0")
      await app.press("id:stream")
    } else if (interruption === "login") await app.waitFor("text:online 1")
    else {
      await app.press("id:panel")
      await ready(app)
    }
    await app.wait(1450)
    expect(sent(app)).toEqual([])
    expect(app.count(coding)).toBe(0)
  })
}

const report = "Check <img src=\"no\"> https://forge.invalid/org/repo/pull/7"
const digest = "5aeb66e44c555fef4b16100eb297325c8006fe493dfd465e4d50acd867bd84e1"
const read = "id:report-" + digest
const shown = "id:worker-report"
const reportUrl = work + "artifacts/" + digest
const submission = {
  id: "result", work_id: "w", assignment_id: "attempt", generation: 1, contract_revision: 1,
  stale: false, artifacts: [{ uri: "artifact://ticket/" + digest, sha256: digest }], evidence: ["Task finished"], updated_seq: 24,
}
function submitted(item = submission, accepted = false): Routes {
  const t = { ...ticket, generation: 1, state: accepted ? "accepted" : "submitted",
    current_submission: accepted ? null : "result", accepted_submission: accepted ? "result" : null }
  return {
    [board]: { body: { ...page, owner_actions: { w: ["accept"] },
      data: { ...page.data, rows: [{ ticket: t, stage: accepted ? "done" : "testing" }] } } },
    [inspect]: { body: { ...envelope, data: [{ ...details, ticket: t, submissions: [item] }] } },
    [reportUrl]: { body: report },
  }
}

for (const accepted of [false, true]) {
  test("the worker report is opt-in, inert text without acceptance, accepted=" + accepted, async () => {
    const app = await launch(submitted(submission, accepted))
    expect(app.count(read)).toBe(1)
    expect(app.requests().filter(r => r.url === reportUrl)).toEqual([])
    await app.press(read)
    await app.waitFor(shown)
    expect(app.count("text:" + report)).toBe(1)
    expect(app.requests().filter(r => r.url === reportUrl).length).toBe(1)
    expect(app.requests().some(r => !r.url.startsWith(api) || r.url === work + "update")).toBe(false)
    await app.press("id:stream")
    await app.waitFor("text:offline 0")
    expect(app.count(shown)).toBe(0)
  })
}

for (const [name, sha256, body] of [
  ["mismatch", digest, "Wrong content"],
  ["NUL", "9450e93faafdac5e4434145a0606c80c3bda28270e8e4d142b68f81db53837ee", "zero\0byte"],
  ["empty", "6c179f21e6f62b629055d8ab40f454ed02e48b68563913473b857d3638e23b28", "  "],
]) {
  test("a worker report fails closed on " + name, async () => {
    const app = await launch({
      ...submitted({ ...submission, artifacts: [{ uri: "artifact://ticket/" + sha256, sha256 }] }),
      [work + "artifacts/" + sha256]: { body },
    })
    expect(app.count("id:report-" + sha256)).toBe(1)
    await app.press("id:report-" + sha256)
    await app.waitFor("text:成果暂时无法读取，请刷新后重试。")
    expect(app.count(shown)).toBe(0)
  })
}

for (const change of ["foreign", "generation", "stale", "id", "uri"]) {
  test("a worker report requires the current submission and a matching URI, change=" + change, async () => {
    const item = { ...submission }
    if (change === "foreign") item.work_id = "foreign"
    if (change === "generation") item.generation++
    if (change === "stale") item.stale = true
    if (change === "id") item.id = "old"
    if (change === "uri") item.artifacts = [{ uri: "artifact://ticket/" + other.head, sha256: digest }]
    const app = await launch(submitted(item))
    expect(app.count(read)).toBe(0)
    expect(app.requests().some(r => r.url === reportUrl)).toBe(false)
  })
}

for (const change of ["owner", "login", "panel", "scope"]) {
  test("a slow worker report cannot survive a change of " + change, async () => {
    let changed = false
    const app = await launch({
      ...submitted(), [reportUrl]: () => { changed = true; return { body: report, delay: 1400 } },
      [bootstrap]: () => changed && change === "owner" ? { status: 403 } : { body: owner },
      [scope]: () => ({ body: changed && change === "scope" ? { ...status, binding: { ...binding, binding_revision: 2 } } : status }),
    })
    expect(app.count(read)).toBe(1)
    await app.press(read)
    await app.waitUntil(() => changed)
    if (change === "panel") await reopen(app)
    if (change === "login") {
      await app.press("id:login")
      await app.waitFor("text:online 1")
    }
    await app.wait(1700)
    expect(app.count(shown)).toBe(0)
    expect(app.requests().filter(r => r.url === reportUrl).length).toBe(1)
    if (change === "owner") expect(app.count("id:work-back")).toBe(0)
  })
}

for (const change of ["branch", "head", "capability", "project", "group", "binding", "epoch", "dispatch", "owner", "unavailable"]) {
  test("a changed offer or permission blocks dispatch: " + change, async () => {
    let changed = false
    const group = { id: "docs", name: "Docs" }
    const app = await launch({
      [bootstrap]: () => changed && change === "owner" ? { status: 403 } : { body: owner },
      [manifest]: () => ({ body: changed && change === "project" ? { ...project, created_at: "2026-01-02T00:00:00Z" } : project }),
      [scope]: () => {
        if (changed) {
          if (change === "dispatch") return { body: { ...status, dispatch_enabled: false } }
          if (change === "binding") return { body: { ...status, binding: { ...binding, binding_revision: 2 } } }
          if (change === "epoch") return { body: { ...status, overview: { ...status.overview,
            snapshot: { ...snapshot, authority_epoch: 6 } } } }
        }
        return { body: status }
      },
      [dispatch]: () => {
        const offered = { ...offer, sections: [group] }
        if (changed) {
          if (change === "unavailable") return { status: 404 }
          if (change === "capability") return { body: { ...offered, coding_available: false } }
          if (change === "group") return { body: { ...offered, sections: [{ ...group, name: "New" }] } }
          if (change === "head" || change === "branch") return { body: { ...offered,
            worktrees: [{ ...tree, [change]: other[change] }] } }
        }
        return { body: offered }
      },
    })
    await choose(app)
    changed = true
    await app.press(confirm)
    await app.waitFor("id:work-error")
    expect(app.count(uncertain) + app.count(coding)).toBe(0)
    expect(sent(app)).toEqual([])
  })
}

for (const failure of [403, 409, 422, 404, 408, "bad ID", "malformed"]) {
  test("a coding receipt cannot be replayed or silently downgraded: " + failure, async () => {
    const app = await launch({ [dispatch]: r => {
      const { start } = JSON.parse(r.body!)
      if (!start) return { body: offer }
      if (typeof failure === "number") return { status: failure }
      return { body: failure === "bad ID" ? receipt("unrelated") : { ...receipt(start.operation_id), errors: null } }
    } })
    await choose(app)
    await app.press(confirm)
    await app.waitFor("id:work-error")
    expect(app.count(uncertain)).toBe(typeof failure !== "number" || failure === 408 ? 1 : 0)
    expect(app.count("text:已提交执行请求") + app.count(coding)).toBe(0)
    expect(sent(app).length).toBe(1)
  })
}

test("an old coding receipt cannot close the reopened ordinary run dialog or retry itself", async () => {
  const app = await launch({ [dispatch]: r => {
    const { start } = JSON.parse(r.body!)
    return start ? { body: receipt(start.operation_id), delay: 2000 } : { body: offer }
  } })
  await choose(app)
  await app.press(confirm)
  await app.waitUntil(() => sent(app).length === 1)
  await reopen(app)
  await prepare(app)
  await app.wait(2200)
  expect(app.accessibility(confirm)?.label).toBe("启动执行")
  expect(app.count("text:已提交执行请求") + app.count(uncertain)).toBe(0)
  expect(sent(app).length).toBe(1)
})

for (const [locale, caption, readLabel] of [
  ["zh-CN", codingLabel, "查看提交内容"], ["zh-TW", "確認並開始編碼", "查看提交內容"],
  ["en-US", "Start coding run", "Read submission"], ["ja-JP", "コーディングを開始", "提出内容を表示"],
  ["fr-FR", "Lancer le codage", "Voir la soumission"], ["hi-IN", "कोडिंग शुरू करें", "सबमिशन पढ़ें"],
]) test("a narrow coding review keeps checkouts, consent and cancellation in view: " + locale, async () => {
  const width = 300
  const app = await launch({}, locale, width)
  await prepare(app)
  expect(app.accessibility(coding)?.checked).toBe("false")
  await app.press(coding)
  expect(app.accessibility(confirm)?.label).toBe(caption)
  for (const selector of [treePicker, coding, confirm, "id:cancel"]) {
    const box = app.layout(selector)!
    expect(box.width > 0 && box.x >= 0 && box.x + box.width <= width).toBe(true)
  }
  await app.press("id:cancel")
  expect(sent(app)).toEqual([])
  const readOnly = await launch(submitted(), locale, width)
  expect(readOnly.accessibility(read)?.label).toBe(readLabel)
  expect(readOnly.requests().some(r => r.url === reportUrl)).toBe(false)
})

for (const path of ["coding", "ordinary", "edit", "refresh", "stream", "board", "before edit", "receipt"]) {
  test("a superseded board load cannot continue under the next visit: " + path, async () => {
    let posted = false, delayed = false, armed = false
    const delay = () => { delayed = true; return 1650 }
    const app = await launch({
      [scope]: () => ({ body: status,
        delay: armed && (posted || path === "refresh" || path === "before edit") && path !== "board" ? delay() : 0 }),
      [board]: () => ({
        body: { ...page, ticket_owner_actions_v1: true, owner_actions: { w: ["start", "cancel"] } },
        delay: posted && path === "board" ? delay() : 0,
      }),
      [dispatch]: r => {
        const { start } = JSON.parse(r.body!)
        if (!start) return { body: offer }
        posted = true
        return { body: receipt(start.operation_id), delay: path === "receipt" ? delay() : 0 }
      },
      ["POST " + work + "update"]: r => {
        posted = true
        return { body: { operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 25 } }
      },
    })
    armed = true
    if (path === "refresh") await app.press("id:work-refresh")
    else {
      if (path === "edit" || path === "before edit") await app.press("id:work-cancel")
      else if (path === "ordinary") await prepare(app)
      else await choose(app)
      await app.press(confirm)
    }
    await app.waitUntil(() => delayed)
    const boardRequests = () => app.requests().filter(r => r.url.startsWith(work)).length
    const initial = boardRequests()
    if (path === "stream") {
      await app.press("id:stream")
      await app.waitFor("text:offline 0")
      await app.press("id:stream")
      await app.waitFor("text:online 0")
    } else {
      await app.press("id:login")
      await app.waitFor("text:online 1")
    }
    await app.wait(1850)
    expect(boardRequests()).toBe(initial)
    expect(app.count("id:ticket-w") + app.count("text:已提交执行请求") + app.count(uncertain)).toBe(0)
    expect(posted).toBe(path !== "refresh" && path !== "before edit")
  })
}

for (const change of ["coding", "ordinary", "sent", "forbidden", "scope denied"]) {
  test("an accepted dispatch is distinct from a subsequent board read failure: " + change, async () => {
    let posted = false
    const app = await launch({
      [scope]: () => {
        if (!posted) return { body: status }
        if (change === "scope denied") return { body: { available: false, readable: false, availability: { kind: "forbidden" } } }
        return { status: change === "forbidden" ? 403 : 503 }
      },
      [dispatch]: r => {
        const { start } = JSON.parse(r.body!)
        if (!start) return { body: offer }
        posted = true
        return { body: { ...receipt(start.operation_id), errors: change === "sent" ? [] : ["Sample failure"] } }
      },
    })
    if (change === "ordinary") await prepare(app)
    else await choose(app)
    await app.press(confirm)
    await app.waitFor(change === "scope denied" ? "id:work-status" : "id:work-error")
    expect(sent(app).length).toBe(1)
    const denied = change === "forbidden" || change === "scope denied"
    expect(app.count("text:已提交执行请求")).toBe(change === "sent" ? 1 : 0)
    expect(app.count("text:分配已提交，启动失败，请检查执行记录。")).toBe(denied || change === "sent" ? 0 : 1)
    expect(app.count("text:读取失败，请检查 Bamboo 连接后重试。")).toBe(denied ? 0 : 1)
    expect(app.count(uncertain)).toBe(0)
  })
}

test("a project client must stop a multi-step operation if the same address changes account", async () => {
  let slow = false
  const app = await launch({ [manifest]: () => ({ body: project, delay: slow ? 1450 : 0 }) })
  const count = (url: string) => app.requests().filter(r => r.url === url).length
  const original = count(scope)
  slow = true
  await app.press("id:client")
  await app.waitUntil(() => count(manifest) === 2)
  await app.press("id:login")
  await app.waitFor("text:online 1")
  await app.waitUntil(() => !!(app.count("text:Stopped") || app.count("text:Loaded")))
  expect(count(scope)).toBe(original)
  expect(app.count("text:Stopped")).toBe(1)
})

test("a fresh login reopens a new board and starts an unrelated run only on demand", async () => {
  const app = await launch()
  const before = calls(app).length
  await app.press("id:login")
  await app.waitFor("text:online 1")
  expect(calls(app).length).toBe(before)
  expect(app.count("id:work-back")).toBe(0)
  await reopen(app)
  await choose(app)
  expect(sent(app)).toEqual([])
  await app.press(confirm)
  await app.waitFor("text:已提交执行请求")
  expect(sent(app).length).toBe(1)
})

test("an offline chat stream keeps an owner-verified ordinary run available without coding", async () => {
  const app = await launch()
  await app.press("id:stream")
  await app.waitFor("text:offline 0")
  expect(app.enabled(start)).toBe(true)
  await prepare(app)
  await pick(app, treePicker, "preview · /repo/one")
  expect(app.count(coding)).toBe(0)
  await app.press(confirm)
  await app.waitFor("text:已提交执行请求")
  expect(sent(app).length).toBe(1)
  expect(sent(app)[0].start.coding).toBe(undefined)
})

// Keep the only private text on Q. The unrelated work item W has its own
// temporary reader for coding, patrol and report checks.
const responding = work + "requests/respond", originalAnswer = "Private reply on the other ticket"
const canAnswer = { ...status, capabilities: {
  ...status.capabilities, multi_pending_v1: true, precise_request_response_v1: true,
}, overview: { ...envelope, data: { work_count: 2, open_questions: 1 } } }

async function replyBoard(extra: Routes, withReport = false) {
  const q = { ...ticket, id: "q", contract: { ...ticket.contract, title: "Questions" } }
  const w = withReport ? { ...ticket, generation: 1, state: "submitted", current_submission: submission.id } : ticket
  const rows = [{ ticket: q, stage: "todo" }, { ticket: w, stage: withReport ? "testing" : "todo" }]
  const counts = { ...page.data.counts, total: 2, todo: withReport ? 1 : 2, testing: withReport ? 1 : 0 }
  return launch({
    [scope]: { body: canAnswer },
    [board]: { body: { ...page, data: { ...page.data, rows, counts } } },
    [inspect]: req => ({ body: { ...envelope, data: [JSON.parse(req.body!).ids[0] === q.id
      ? { ...details, ticket: q, requests: [{ ...question, work_id: q.id }] }
      : { ...details, ticket: w, submissions: withReport ? [submission] : [] }] } }),
    ["POST " + responding]: { status: 503 },
    [reportUrl]: { body: report },
    ...extra,
  })
}

async function pressReady(app: App, id: string) {
  await app.waitUntil(() => app.shows(id) && app.enabled(id))
  await app.press(id)
}
async function loseReply(app: App) {
  await pressReady(app, "id:ticket-q")
  await pressReady(app, "id:work-answer-r")
  await app.type("id:work-answer", originalAnswer)
  await pressReady(app, confirm)
  await app.waitFor("id:work-error")
}

async function verifyReply(app: App, retained: boolean) {
  await pressReady(app, "id:work-refresh")
  await pressReady(app, "id:ticket-q")
  await app.waitFor("id:work-uncertain-r")
  expect(app.count("id:work-answer-r")).toBe(0)
  expect(app.count("id:work-retry-r")).toBe(retained ? 1 : 0)
  if (retained) {
    await pressReady(app, "id:work-retry-r")
    await app.waitFor("id:work-retry-answer")
  }
  expect(app.texts().includes(originalAnswer)).toBe(retained)
  expect(app.requests().filter(r => r.url === responding).length).toBe(1)
}

for (const [via, result] of [
  ["coding", "owner"], ["coding", "scope"], ["coding", "disabled"], ["coding", "read-only"],
  ["coding", "receipt"], ["coding", "offline"], ["patrol", "disabled"], ["patrol", "read-only"],
  ["patrol", "offline"], ["report", "disabled"], ["report", "read-only"], ["report", "offline"],
]) {
  test("reply privacy after an independent " + via + " check · " + result, async () => {
    let checking = false, observed = false
    const app = await replyBoard({
      [bootstrap]: () => {
        if (checking && result === "owner") { observed = true; return { status: 403 } }
        return { body: owner }
      },
      [scope]: () => {
        if (!checking) return { body: canAnswer }
        observed = true
        if (result === "scope") return { status: 401 }
        if (result === "offline") return { status: 503 }
        if (result === "disabled") return { body: { available: false, readable: false,
          availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } } }
        if (result === "read-only") return { body: { ...canAnswer, mutation_enabled: false, dispatch_enabled: false } }
        return { body: canAnswer }
      },
      [dispatch]: req => JSON.parse(req.body!).start ? { status: 403 } : { body: offer },
    }, via === "report")
    await pressReady(app, "id:work-back")
    await loseReply(app)
    await pressReady(app, "id:work-refresh")
    await pressReady(app, "id:ticket-w")
    await ready(app)
    if (via === "coding") await choose(app)
    const before = app.requests().length
    checking = true
    await pressReady(app, via === "coding" ? confirm : via === "patrol" ? "id:patrol-toggle" : read)
    await app.waitUntil(() => observed && app.enabled("id:work-refresh") && (
      app.shows("id:work-error") || app.shows("id:patrol-error") || app.shows("id:patrol-report") ||
      app.shows(shown) || app.shows("text:成果暂时无法读取，请刷新后重试。")))
    checking = false
    const reads = app.requests().slice(before)
    const checks = result === "owner" ? 0 : via !== "coding" && result === "read-only" ? 2 : 1
    expect(reads.filter(r => r.url === scope).length).toBe(checks)
    expect(reads.filter(r => r.url === manifest).length).toBe(checks)
    expect(calls(app).length).toBe(via !== "coding" ? 0 : result === "owner" ? 1 : result === "receipt" ? 3 : 2)
    expect(sent(app).length).toBe(result === "receipt" ? 1 : 0)
    expect(app.requests().filter(r => r.url === reportUrl).length).toBe(via === "report" && result === "read-only" ? 1 : 0)
    await verifyReply(app, result === "offline")
  })
}

for (const via of ["patrol", "report"]) {
  test("a superseded " + via + " denial cannot remove a later answer", async () => {
    let release!: () => void, armed = false, held = false, returned = false
    const hold = new Promise<void>(resolve => { release = resolve })
    const app = await replyBoard({
      [scope]: async () => {
        if (!armed || held) return { body: canAnswer }
        held = true
        await hold
        returned = true
        return { body: { available: false, readable: false,
          availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } } }
      },
    }, via === "report")
    armed = true
    try {
      await pressReady(app, via === "patrol" ? "id:patrol-toggle" : read)
      await app.waitUntil(() => held)
      await pressReady(app, "id:work-refresh")
      await loseReply(app)
    } finally { release() }
    await app.waitUntil(() => returned)
    await verifyReply(app, true)
  })
}

for (const loss of ["read-only", "capability", "disabled", "epoch", "network"]) {
  test("an active patrol check retires an already-open reply · " + loss, async () => {
    let armed = false, held = false, release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const app = await replyBoard({
      [scope]: async () => {
        if (!armed) return { body: canAnswer }
        held = true
        await wait
        if (loss === "network") return { status: 503 }
        if (loss === "epoch") return { body: { ...canAnswer, overview: {
          ...canAnswer.overview, snapshot: { ...snapshot, authority_epoch: 6 },
        } } }
        if (loss === "disabled") return { body: { available: false, readable: false,
          availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } } }
        return { body: loss === "read-only" ? { ...canAnswer, mutation_enabled: false }
          : { ...canAnswer, capabilities: status.capabilities } }
      },
    })
    await pressReady(app, "id:work-back")
    await loseReply(app)
    await pressReady(app, "id:work-refresh")
    await pressReady(app, "id:ticket-q")
    await app.waitFor("id:work-retry-r")
    armed = true
    try {
      await pressReady(app, "id:patrol-toggle")
      await app.waitUntil(() => held)
      await pressReady(app, "id:work-retry-r")
      await app.waitFor("id:work-retry-answer")
    } finally { release() }
    await app.waitUntil(() => app.shows("id:work-error") || app.shows("id:patrol-error") || app.shows("id:patrol-report"))
    expect(app.texts().includes(originalAnswer)).toBe(loss === "network")
    expect(app.count("id:work-answer")).toBe(0)
    expect(app.shows(confirm)).toBe(loss === "network")
    expect(app.requests().filter(r => r.url === responding).length).toBe(1)
  })
}

for (const entry of ["work", "projects"]) {
  test("a replacement login closes the old board until an explicit new admission: " + entry, async () => {
    const app = await launch({
      [api + "projects"]: { body: { projects: [project] } },
      [manifest + "/session-categories"]: { body: { categories: [] } },
      [api + "sessions?kind=root&project_id=p1&limit=60&offset=0"]: { body: { sessions: [], total: 0 } },
    })
    if (entry === "projects") {
      await app.press("id:projects")
      await app.waitFor("id:project-tab-work")
      await app.waitUntil(() => app.enabled("id:project-tab-work"))
      await app.press("id:project-tab-work")
      await app.waitFor("id:ticket-w")
    }
    const reads = () => app.requests().filter(r => r.url.startsWith(work) || r.url === manifest).length
    const before = reads()
    await app.press("id:login")
    await app.waitFor("text:online 1")
    expect(app.count("id:work-refresh") + app.count("id:ticket-w") + app.count("text:Lotus")).toBe(0)
    expect(reads()).toBe(before)
    await app.press("id:project-reconnect")
    if (entry === "projects") {
      await app.waitUntil(() => app.enabled("id:project-tab-work"))
      await app.press("id:project-tab-work")
      await app.waitFor("id:ticket-w")
      await app.press("id:ticket-w")
    }
    await ready(app)
    expect(reads() > before).toBe(true)
    await choose(app)
    await app.press(confirm)
    await app.waitFor("text:已提交执行请求")
    expect(sent(app).length).toBe(1)
  })
}
