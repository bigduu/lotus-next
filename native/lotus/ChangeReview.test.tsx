import { open, test, expect, type OpenOptions } from "nsh/test"
import { api as dockApi, start as openDock } from "./ProjectParityNetwork"
import { groupFiles, reviewed, safeName, searchFiles } from "./ReviewFiles"
import { projectEdits, rootEdits, rootEditsClipped } from "./ReviewSources"

const base = "http://127.0.0.1:19389/api/v1/"
const descendants = (offset = 0) => base + "sessions?limit=5&offset=" + offset + "&kind=child&root_session_id=root"
const history = (id: string) => base + "history/" + id
const child = (id: string, kind = "local") => ({
  id, kind: "child", title: "Builder", workspace_path: "/studio", root_session_id: "root",
  created_at: "2025-12-01T00:00:00.000Z", placement: { kind },
})
const result = (id: string, file = "src/app.ts", second = 40) => {
  const created_at = new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString()
  const call = { id: "repeat", function: { name: "Edit", arguments: "{}" } }
  return {
    session_id: id,
    messages: [
      { id: "m", role: "assistant", tool_calls: [call], created_at },
      { id: "t", role: "tool", tool_call_id: call.id, created_at,
        content: JSON.stringify({ file_path: file, operation: "Edit", diff: { unified: "+actor-" + id } }) },
    ],
  }
}
const launch = (network: OpenOptions["network"] = {}, width = 730) =>
  open("./ChangeReviewFixture.tsx", { platform: "macos", width, height: 1000, network })

test("actor placement, unresolved paths, ordering and corrections follow the same file identity", () => {
  const local = (id: string, path: string, second: number) => projectEdits(child(id), result(id, path, second))[0]
  const first = local("a", "/private/tmp/project/app.ts", 10)
  const second = local("b", "/tmp/project/app.ts", 20)
  const [file] = groupFiles([second, first])
  expect(file.edits.map((edit) => edit.actor)).toEqual(["a", "b"])
  expect(file.plus).toBe(2)
  expect(reviewed(file, [first, second])).toBe(true)
  expect(reviewed(file, [second, first])).toBe(false)
  const remote = projectEdits(child("c", "remote"), result("c", "/tmp/project/app.ts"))[0]
  expect(groupFiles([first, second, remote]).length).toBe(2)
  const relative = (id: string) => projectEdits({ ...child(id), workspace_path: null }, result(id))[0]
  expect(groupFiles([relative("a"), relative("b")]).length).toBe(2)
  const windows = groupFiles([local("a", "C:\\dev\\file.ts", 10), local("b", "C:/dev/file.ts", 20)])
  expect(windows.length).toBe(1)
  expect(searchFiles(windows, "DEV\\FILE").length).toBe(1)
  expect(safeName("a\u202eb\n")).toBe("a�b�")
})

test("visible row indexes never affect edit identities and hidden results are not file evidence", () => {
  const source = result("actor")
  const item = { id: "stable", role: "assistant" as const, content: "", created_at: "2026-01-01",
    tools: [{ id: "call", name: "Edit", result: source.messages[1].content! }] }
  const [first] = rootEdits([item], "/studio")
  const [second] = rootEdits([{ ...item, id: "older", tools: [] }, item], "/studio")
  expect(first.id).toBe(second.id)
  expect(rootEdits([{ ...item, tools: [{ ...item.tools[0], hidden: true }] }], "/studio")).toEqual([])
  const clipped = { ...item.tools[0], resultTruncated: true }
  expect(rootEdits([{ ...item, tools: [clipped] }], "/studio")).toEqual([])
  expect(rootEditsClipped([{ ...item, tools: [{ ...clipped, hidden: true }, { ...clipped, failed: true }] }])).toBe(false)
  expect(() => projectEdits(child("actor"), { ...source, session_created_at: "other" })).toThrow()
  const late = { ...source, messages: [...source.messages].reverse() }
  expect(projectEdits(child("actor"), late)).toEqual([])
})

for (const width of [750, 310]) {
  test("file pages, folder search and an open, marked row survive older messages · " + width, async () => {
    const app = await launch({}, width)
    await app.waitFor("id:review-file-0")
    expect(app.requests().length).toBe(0)
    await app.press("id:review-file-0")
    await app.press("id:mark-reviewed")
    await app.press("id:review-discuss")
    await app.type("id:review-note", "Keep this")
    await app.press("id:review-older")
    await app.waitFor("id:review-file-1")
    expect(app.value("id:review-note")).toBe("Keep this")
    expect(app.texts().join("").includes("已看 1 / 2")).toBe(true)
    await app.press("id:many-files")
    await app.press("id:review-browse")
    await app.waitFor("id:review-file-4")
    expect(app.shows("id:review-file-5")).toBe(false)
    const bounds = app.layout("id:review-file-0")!
    expect(bounds.x + bounds.width <= width).toBe(true)
    await app.press("id:files-next")
    await app.waitFor("text:dir-0/app.ts")
    await app.type("id:review-search", "DIR-6\\app.ts")
    await app.waitFor("text:dir-6/app.ts")
    expect(app.shows("id:review-file-1")).toBe(false)
    await app.clear("id:review-search")
    await app.press("id:review-unseen")
    expect(app.shows("text:src/app.ts")).toBe(false)
    expect(app.requests().length).toBe(0)
  })
}

test("older pages remain anchored by edit identity, and changing an off-page edit revokes the file mark", async () => {
  const app = await launch()
  await app.press("id:many-edits")
  await app.press("id:review-file-0")
  await app.waitFor("id:edits-prev")
  await app.press("id:mark-reviewed")
  await app.press("id:amend")
  expect(app.texts().join("").includes("已看 0 / 1")).toBe(true)
  await app.press("id:edits-prev")
  await app.press("id:review-edit-4")
  await app.press("id:review-discuss")
  await app.type("id:review-note", "Anchored")
  await app.press("id:prepend")
  expect(app.value("id:review-note")).toBe("Anchored")
  await app.press("id:review-comment")
  expect(app.texts().join("").includes("/studio/src/app.ts\nAnchored")).toBe(true)
  await app.press("id:replace")
  expect(app.shows("id:mark-reviewed")).toBe(false)
  expect(app.requests().length).toBe(0)
})

test("descendants are read one page at a time and matching actor IDs select edits on a shared local path", async () => {
  const app = await launch({
    [descendants()]: { body: { sessions: [child("alpha"), child("beta")], total: 3, offset: 0 } },
    [descendants(2)]: { body: { sessions: [child("gamma", "remote")], total: 3, offset: 2 } },
    [history("alpha")]: { body: result("alpha", "/studio/src/app.ts", 25) },
    [history("beta")]: { body: result("beta", "./src/app.ts", 45) },
    [history("gamma")]: { body: result("gamma", "/studio/src/app.ts") },
  })
  await app.press("id:review-children")
  await app.waitFor("id:review-more")
  expect(app.requests().length).toBe(3)
  await app.type("id:review-search", "alpha")
  await app.press("id:review-file-0")
  await app.waitFor("text:+actor-alpha")
  await app.press("id:review-discuss")
  await app.type("id:review-note", "Confirm")
  await app.press("id:review-comment")
  expect(app.texts().join("").includes("Builder · alpha")).toBe(true)
  await app.clear("id:review-search")
  await app.press("id:review-more")
  await app.waitFor("id:review-file-1")
  expect(app.requests().length).toBe(5)
  await app.type("id:review-search", "gamma")
  await app.press("id:review-file-0")
  await app.waitFor("text:+actor-gamma")
  expect(app.requests().every((r) => r.method === "GET")).toBe(true)
  await app.press("id:revoke")
  expect(app.shows("text:+actor-gamma")).toBe(false)
  expect(app.shows("id:review-children")).toBe(false)
  expect(app.shows("id:review-file-0")).toBe(true)
})

for (const problem of ["scope", "offset", "denied", "incomplete"]) {
  test("bad coverage is visible and never fetches an unverified child · " + problem, async () => {
    const actor = problem === "scope" ? { ...child("alpha"), root_session_id: "different" } : child("alpha")
    const app = await launch({
      [descendants()]: { body: { sessions: [actor], total: 1, offset: problem === "offset" ? 1 : 0 } },
      [history("alpha")]: problem === "denied" ? { status: 403, body: "server detail" }
        : { body: { ...result("alpha"), truncated: true } },
    })
    await app.press("id:review-children")
    await app.waitFor(problem === "incomplete" ? "id:review-incomplete" : "id:panel-error")
    expect(app.requests().length).toBe(problem === "scope" || problem === "offset" ? 1 : 2)
    expect(app.texts().join("").includes("server detail")).toBe(false)
    expect(app.shows("id:review-file-0")).toBe(true)
  })
}

test("a child note stays out of the main draft when an open review loses its login", async () => {
  const app = await openDock({
    [dockApi + "sessions?limit=5&offset=0&kind=child&root_session_id=manager"]: {
      body: { sessions: [{ ...child("a"), root_session_id: "manager" }], total: 1, offset: 0 },
    },
    [dockApi + "history/a"]: { body: result("a", "private/child.ts") },
  }, "zh-CN", 1000, "./ProjectVisitDockFixture.tsx")
  await app.waitFor("id:show-review")
  await app.press("id:show-review")
  await app.waitFor("id:review-children")
  await app.press("id:review-children")
  await app.waitFor("id:review-file-0")
  await app.press("id:review-file-0")
  await app.press("id:review-discuss")
  await app.type("id:review-note", "Private note")
  expect(app.enabled("id:review-comment")).toBe(true)
  await app.press("id:replace-login")
  await app.waitFor("text:Replaced")
  await app.waitFor("id:review-unavailable")
  expect(app.count("id:review-comment") + app.count("id:review-note") + app.count("id:review-file-0")).toBe(0)
  await app.press("id:rollback")
  await app.waitFor("text:Replaced", { state: "gone" })
  expect(app.count("id:review-children") + app.count("id:review-note")).toBe(0)
  expect(app.requests().filter(r => r.url === dockApi + "history/a").length).toBe(1)
})

for (const status of [401, 403, 404, 503]) {
  test("a child read failure only retires the affected review after confirmed loss · " + status, async () => {
    let fail = false
    const app = await launch({
      [descendants()]: { body: { sessions: [child("a")], total: 1, offset: 0 } },
      [history("a")]: () => fail ? { status } : { body: result("a", "private/child.ts") },
    })
    const file = "id:review-file-0", note = "id:review-note"
    await app.press(file)
    await app.press("id:review-discuss")
    await app.type(note, "Parent note")
    await app.press("id:mark-reviewed")
    await app.press("id:review-children")
    await app.waitFor("id:review-file-1")
    await app.press(file)
    await app.waitFor("text:+actor-a")
    await app.press("id:review-discuss")
    await app.type(note, "Child note")
    await app.press("id:mark-reviewed")
    fail = true
    await app.press("id:reload-pane")
    await app.waitFor(note, { state: "gone" })
    fail = false
    await app.press(app.count("id:review-children") ? "id:review-children" : "id:reload-pane")
    await app.waitFor("id:review-file-1")
    await app.waitFor("text:+actor-a")
    expect(app.texts().join("").includes(status === 503 ? "已看 2 / 2" : "已看 1 / 2")).toBe(true)
    if (!app.count(note)) await app.press("id:review-discuss")
    expect(app.value(note)).toBe(status === 503 ? "Child note" : "")
    await app.press("id:review-file-1")
    expect(app.value(note)).toBe("Parent note")
  })
}

for (const invalid of ["switch-session", "replace", "revoke"]) {
  test("a late child read cannot publish or continue after " + invalid, async () => {
    const app = await launch({
      [descendants()]: { body: { sessions: [child("a"), child("b")], total: 2, offset: 0 } },
      [history("a")]: { body: result("a", "private/path.ts"), delay: 550 },
      [history("b")]: { body: result("b") },
    })
    await app.press("id:review-file-0")
    await app.press("id:mark-reviewed")
    await app.press("id:review-children")
    await app.waitUntil(() => app.requests().some((r) => r.url === history("a")))
    await app.press("id:" + invalid)
    await app.wait(650)
    expect(app.requests().some((r) => r.url === history("b"))).toBe(false)
    expect(app.texts().join("").includes("private/path.ts")).toBe(false)
    expect(app.texts().join("").includes("已看 0 / 1")).toBe(true)
    expect(app.shows("id:mark-reviewed")).toBe(false)
  })
}

test("a visible root edit clipped by the safe tool preview stays partial after loading all pages", async () => {
  const app = await launch({ [descendants()]: { body: { sessions: [], total: 0, offset: 0 } } })
  await app.press("id:review-older")
  await app.press("id:review-children")
  await app.waitFor("id:review-incomplete", { state: "gone" })
  await app.press("id:clipped")
  await app.waitFor("id:review-incomplete", { timeout: 1000 })
  expect(app.shows("id:review-file-0")).toBe(false)
  expect(app.texts().join("").includes("long.ts")).toBe(false)
})

for (const fault of ["ok", "gap", "repeat", "revoked", "growth", "shrink", "tail"]) {
  test("only a requested contiguous earlier child page can change a reviewed file · " + fault, async () => {
    const older = history("a") + "?limit=100&before_message_id=m"
    const next = result("a", "src/app.ts", 10)
    const app = await launch({
      [descendants()]: { body: { sessions: [child("a")], total: 1, offset: 0 } },
      [history("a")]: { body: { ...result("a"), is_delta: false, history_start_index: 2,
        total_message_count: fault === "tail" ? 5 : 4, next_before_message_id: "m" } },
      [older]: fault === "revoked" ? { status: 403 } : { body: {
        ...next, messages: next.messages.map((m) => ({ ...m, id: fault === "repeat" ? m.id : m.id + "-earlier" })),
        is_delta: false, history_start_index: fault === "gap" ? 1 : 0,
        total_message_count: fault === "shrink" ? 3 : fault === "tail" || fault === "growth" ? 5 : 4,
        next_before_message_id: fault === "gap" ? "older" : null,
      } },
    })
    await app.press("id:review-children")
    await app.waitFor("id:review-history-older")
    await app.press("id:review-file-0")
    await app.waitFor("text:+actor-a")
    await app.press("id:mark-reviewed")
    await app.press("id:review-discuss")
    await app.type("id:review-note", "Only A")
    expect(app.requests().length).toBe(2)
    await app.press("id:review-history-older")
    if (fault === "ok" || fault === "tail") {
      await app.waitFor("id:review-edit-2")
      expect(app.shows("id:review-history-older")).toBe(false)
      expect(app.texts().join("").includes("已看 0 / 1")).toBe(true)
      expect(app.value("id:review-note")).toBe("Only A")
      await app.press("id:review-older")
      await app.waitFor("id:review-older", { state: "gone" })
      expect(app.shows("id:review-incomplete")).toBe(fault === "tail")
    } else {
      await app.waitFor("id:panel-error", { timeout: 1500 })
      expect(app.shows("id:review-edit-2")).toBe(false)
      expect(app.shows("text:+actor-a")).toBe(fault !== "revoked")
      expect(app.shows("id:review-note")).toBe(fault !== "revoked")
    }
    expect(app.requests().filter((r) => r.url === older).length).toBe(1)
  })
}
