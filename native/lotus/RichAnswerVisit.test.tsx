import { expect, test } from "nsh/test"
import { api, composerApp, root, type Routes } from "./composerHarness"

const form = (title: string) => '~~~lotus-ui\n' + JSON.stringify({ version: 4, blocks: [
  { type: "form", source: "answer.data", title, fields: [{ type: "text", label: "Comment", required: true }] },
] }) + '\n~~~'
const calculation = '~~~lotus-jsx\nconst [n,setN]=useState(2)\nreturn <Stack><Metric label="Total" value={n*5} unit="GBP"/><Button onClick={()=>setN(1)}>Minimum</Button></Stack>\n~~~'
const tasks = '~~~lotus-ui\n{"version":2,"source":"session.tasks","blocks":[{"type":"tasks"}]}\n~~~'
const note = "id:assistant-answer-region-0-0-field-0"

function start(body: (revision: number) => string, routes: Routes = {}) {
  let revision = 0
  const row = { role: "assistant", created_at: root.created_at }
  return composerApp(root.id, {
    [api + "history/one"]: () => ({ body: { session_id: root.id, messages: [
      { ...row, id: "stamp", content: "Snapshot " + ++revision },
      { ...row, id: "answer", content: body(revision) },
    ] } }),
    ...routes,
  }, {}, "./RichAnswerVisitFixture.tsx")
}

test("a terminal refresh keeps local edits until the assistant reply changes", async () => {
  const app = await start(n => form(n < 3 ? "Quote" : "Correction") + "\n\n" + calculation)
  await app.waitFor(note)
  await app.press("id:assistant-answer-region-1-1-button")
  await app.waitFor("text:5 GBP")
  await app.type(note, "Local only")
  await app.keyboard.press("mod+j")
  await app.waitFor("text:Snapshot 2")
  expect(app.value(note)).toBe("Local only")
  expect(app.shows("text:5 GBP")).toBe(true)
  await app.keyboard.press("mod+j")
  await app.waitFor("text:Snapshot 3")
  await app.waitFor("text:Correction")
  expect(app.value(note)).toBe("")
  expect(app.shows("text:10 GBP")).toBe(true)
  expect(app.value("id:message-input")).toBe("")
  expect(app.requests().some(r => r.body?.includes("Local only"))).toBe(false)
})

test("a new login retires local form edits and an in-flight task view on the same host", async () => {
  let release!: () => void, reads = 0, returned = false
  const wait = new Promise<void>(resolve => { release = resolve })
  const app = await start(() => form("Quote") + "\n\n" + tasks, {
    [api + "task/one"]: async () => {
      reads++
      await wait
      returned = true
      return { body: { session_id: root.id, items: [
        { id: "a", description: "Old task", depends_on: [], status: "pending" },
      ] } }
    },
  })
  const refresh = "id:assistant-answer-region-1-tasks"
  try {
    await app.waitFor(refresh)
    await app.type(note, "Local only")
    await app.press(refresh)
    await app.waitUntil(() => reads === 1)
    await app.keyboard.press("mod+i")
    await app.waitUntil(() => !!app.storage()["fixture.replaced"])
    await app.waitFor("id:connect")
    expect(app.count("text:lotus-ui") + app.count("text:Snapshot 1")).toBe(0)
    expect(app.count(note) + app.count(refresh)).toBe(0)
  } finally { release() }
  await app.waitUntil(() => returned)
  const readsBefore = app.requests().filter(r => r.url === api + "history/one").length
  await app.keyboard.press("mod+j")
  await app.waitFor("id:connect")
  expect(app.requests().filter(r => r.url === api + "history/one").length).toBe(readsBefore)
  expect(app.count("text:Snapshot 2") + app.count(note) + app.count(refresh)).toBe(0)
  await app.press("id:connect")
  await app.waitFor("id:session-one")
  await app.press("id:session-one")
  await app.waitFor("text:Snapshot 2")
  await app.waitFor(note)
  expect(app.value(note)).toBe("")
  expect(app.shows("text:Old task")).toBe(false)
  expect(reads).toBe(1)
})

for (const event of ["same reply", "access denied", "reply replaced"]) {
  test("a temporary session outage hides local edits until reverified · " + event, async () => {
    let status = 200
    const app = await start(n =>
      form(event === "reply replaced" && n === 3 ? "Different" : "Quote") + "\n\n" + calculation, {
      [api + "sessions/one"]: () => status === 200 ? { headers: { etag: '"1"' }, body: { session: root } } : { status },
    })
    await app.waitFor(note)
    await app.press("id:assistant-answer-region-1-1-button")
    await app.waitFor("text:5 GBP")
    await app.type(note, "Local only")
    await app.press("id:assistant-answer-region-0-0-review")
    await app.waitFor("id:assistant-answer-region-0-0-summary")
    let revision = 1
    for (status of event === "access denied" ? [503, 503, 403] : [503, 503]) {
      await app.keyboard.press("mod+j")
      await app.waitFor("text:Snapshot " + ++revision)
      await app.waitUntil(() => app.texts().join("").includes(String(status)))
      expect(app.count(note)).toBe(0)
      expect(app.texts().some(s => s.includes("Local only"))).toBe(false)
    }
    status = 200
    await app.keyboard.press("mod+j")
    await app.waitFor("text:Snapshot " + ++revision)
    await app.waitFor(note)
    expect(app.value(note)).toBe(event === "same reply" ? "Local only" : "")
    expect(app.shows(event === "same reply" ? "text:5 GBP" : "text:10 GBP")).toBe(true)
    expect(app.count("id:assistant-answer-region-0-0-summary")).toBe(0)
    expect(JSON.stringify(app.storage()).includes("Local only")).toBe(false)
    expect(app.requests().some(r => r.body?.includes("Local only"))).toBe(false)
  })
}
