import { expect, open, test, type OpenOptions } from "nsh/test"
import { fileOptions, triggerAt, insertCandidate } from "./ComposerCandidates"
import { parseConversationHistory } from "./ConversationHistory"
const base = "http://127.0.0.1:19321",
  api = base + "/api/v1/"
const session = "one"
const fileEndpoint = "POST " + api + "workspace/files"
const item = { name: "docs/file.ts", path: "/sample/docs/file.ts", is_directory: false }
const openSuggestions = (routes: Exclude<NonNullable<OpenOptions["network"]>, string> = {}) =>
  open("./SuggestionsFixture.tsx", {
    width: 730,
    height: 540,
    platform: "macos",
    network: {
      [fileEndpoint]: { body: [item, { ...item, path: "/sample/hello.ts" }] },
      [api + "skills"]: {
        body: {
          skills: [
            { id: "id-example", name: "example", prompt: "never-display", description: "callable" },
            { id: "private", name: "ignored", disabled: true },
          ],
        },
      },
      ...routes,
    },
  })
test("mention parser accepts only explicit file references and preserves text outside the caret", () => {
  expect(triggerAt("me@example.org", 14)).toBe(null)
  expect(triggerAt("/goal @work", 11)).toBe(null)
  expect(triggerAt("note /", 6)).toBe(null)
  const text = "📁 before @do suffix",
    caret = text.indexOf(" suffix")
  const mark = triggerAt(text, caret)!
  expect(mark.filter).toBe("do")
  expect(insertCandidate(text, mark, { kind: "file", label: "doc", id: "docs/a @ b.md" }).text).toBe(
    "📁 before @docs/a @ b.md suffix",
  )
  expect(triggerAt("(@abc", 5)?.filter).toBe("abc")
})
test("workspace options exclude directories, traversal, hidden files and siblings", () => {
  const rows = [
    item,
    { ...item, is_directory: true, path: "/sample/docs" },
    { ...item, path: "/sample/../private" },
    { ...item, path: "/sample-other/secret" },
    { ...item, path: "/sample/.secret" },
  ]
  expect(fileOptions("/sample", rows).map((x) => x.id)).toEqual([item.path])
  expect(fileOptions("C:\\repo", [{ ...item, path: "C:\\repo\\a.md" }]).map((x) => x.label)).toEqual(["a.md"])
})
test("slash selection opens a command without submitting the draft", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "/lo")
  await app.waitFor("text:/loop")
  await app.keyboard.press("tab")
  await app.waitFor("text:draft=/loop ")
  expect(app.count("id:composer-suggestions")).toBe(0)
  expect(app.texts().includes("sent=")).toBe(true)
})
test("an explicit built-in command is submitted once through the original handler", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "/goal")
  await app.waitFor("text:/goal")
  await app.keyboard.press("enter")
  await app.waitFor("text:sent=/goal")
})
test("file suggestions load one scoped list, keyboard selection inserts the full path", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "check @")
  await app.waitFor("id:suggestion-1")
  await app.keyboard.press("down")
  await app.keyboard.press("enter")
  await app.waitFor("text:draft=check @/sample/hello.ts ")
  const calls = app.requests().filter((r) => r.url === api + "workspace/files")
  expect(calls.length).toBe(1)
  expect(JSON.parse(calls[0].body!)).toEqual({ path: "/sample", max_entries: 500, max_depth: 3, include_hidden: false })
  expect(app.texts().includes("sent=")).toBe(true)
})
test("a skill selection sets only its explicit ID and never displays the prompt", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "/exam")
  await app.waitFor("text:/example")
  expect(app.texts().join().includes("never-display")).toBe(false)
  await app.press("id:suggestion-0")
  await app.waitFor("text:skill=id-example")
  expect(app.count("id:composer-suggestions")).toBe(0)
  expect(app.texts().includes("draft=")).toBe(true)
})
test("escape keeps a typed path and visitor access never requests files", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "@doc")
  await app.waitFor("text:@docs/file.ts")
  await app.keyboard.press("escape")
  expect(app.count("id:composer-suggestions")).toBe(0)
  expect(app.texts().includes("draft=@doc")).toBe(true)
  const other = await openSuggestions()
  await other.press("id:owner")
  await other.type("id:input", "@doc")
  expect(other.requests().length).toBe(0)
})
test("only committed final messages show safe reported token totals including zero", () => {
  const m = {
    id: "first",
    role: "assistant",
    phase: "final_answer",
    content: "ok",
    created_at: "2026-01-01T00:00:00Z",
    metadata: { turn_stats: { total_tokens: 0 } },
  }
  const response = parseConversationHistory(
    { base, session },
    {
      session_id: session,
      messages: [
        m,
        { ...m, id: "progress", phase: "commentary" },
        { ...m, id: "bad", metadata: { turn_stats: { total_tokens: "100" } } },
        {
          ...m,
          id: "background",
          metadata: { runtime_kind: "background_exec_wait", turn_stats: { total_tokens: 45 } },
        },
        { ...m, id: "user", role: "user" },
        { ...m, id: "answer", metadata: { turn_stats: { total_tokens: 300 } } },
      ],
    },
  )
  expect(response.messages.flatMap((row) => (row.totalTokens === undefined ? [] : [row.totalTokens]))).toEqual([0, 300])
})
test("a delayed previous workspace never wins and active mentions suppress model completion", async () => {
  const app = await openSuggestions({
    [fileEndpoint]: (req) => {
      const workspace = JSON.parse(req.body!).path
      return workspace === "/sample"
        ? { body: [item], delay: 450 }
        : { body: [{ ...item, path: "/other/docs/other.ts" }] }
    },
  })
  await app.type("id:input", "check @doc")
  await app.press("id:workspace")
  await app.waitFor("text:@docs/other.ts")
  await app.wait(850)
  expect(app.count("text:@docs/file.ts")).toBe(0)
  expect(app.count("text:@docs/other.ts")).toBe(1)
  expect(app.requests().some((r) => r.url.includes("draft-completion"))).toBe(false)
})
test("new characters filter the same workspace read, then a pointer insertion retains following text", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "see @doc next")
  await app.press("id:caret")
  await app.waitFor("text:@docs/file.ts")
  await app.press("id:suggestion-0")
  expect(app.texts().includes("draft=see @/sample/docs/file.ts next")).toBe(true)
})
test("transcript renders a reported zero without guessing a missing value", async () => {
  const created_at = "2026-01-01T00:00:00Z"
  const messages = [
    {
      id: "answer",
      role: "assistant",
      phase: "final_answer",
      created_at,
      content: "ok",
      metadata: { turn_stats: { total_tokens: 0 } },
    },
    { id: "second", role: "assistant", phase: "final_answer", created_at, content: "no stats" },
  ]
  const app = await open("./ConversationFixture.tsx", {
    platform: "macos",
    width: 720,
    height: 760,
    network: {
      [api + "sessions/one"]: { body: { session: { id: "one" } } },
      [api + "history/one"]: { body: { session_id: "one", messages } },
    },
  })
  await app.waitFor("id:tokens-answer")
  expect(app.count("id:tokens-second")).toBe(0)
  expect(app.texts().includes("0 个 token")).toBe(true)
})

test("IME composition suppresses the keymap before an uncommitted candidate can be inserted", async () => {
  const app = await openSuggestions()
  await app.type("id:input", "/lo")
  await app.waitFor("text:/loop")
  await app.compose("id:input", "zhong")
  expect(app.count("id:composer-suggestions")).toBe(0)
  await app.compose("id:input", "")
  expect(app.texts().includes("draft=/lo")).toBe(true)
  expect(app.texts().includes("sent=")).toBe(true)
})
