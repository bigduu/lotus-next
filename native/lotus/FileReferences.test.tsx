import { test, expect, type App } from "nsh/test"
import { pathReferences, referenceInsertion } from "./FileReferences"
import { api, bootstrap, composerApp, root } from "./composerHarness"

const input = "id:message-input"
const accept = "id:insert-paths"
const cancel = "id:cancel-paths"
const session = { ...root, workspace_path: "/tmp/repo" }
const current = api + "sessions/one"
const document = "file:///tmp/repo/docs/" + encodeURIComponent("设计 文档@v2.md")
const sibling = "file:///tmp/repo-other/a.txt"
const send = (a: App) => a.requests().filter(r => r.method === "POST" && r.url.endsWith("/api/v1/chat"))
const predictions = (a: App) => a.requests().filter(r => r.url.endsWith("/chat/draft-completion"))
const start = async (get = () => ({ headers: { etag: '"1"' }, body: { session } })) => {
  const a = await composerApp("one", { [current]: get })
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled(input))
  return a
}

test("a drop previews local references and sends only the explicitly inserted text", async () => {
  const a = await start()
  await a.type(input, "Check")
  await a.dropFiles(input, [document, sibling, "https://example.org/", "file:///tmp/line%0Abreak"])
  expect(a.shows(accept)).toBe(true)
  expect(a.value(input)).toBe("Check")
  expect(send(a).length).toBe(0)
  await a.press(accept)
  const result = "Check @docs/设计 文档@v2.md @/tmp/repo-other/a.txt "
  await a.waitUntil(() => a.value(input) !== "Check")
  expect(a.value(input)).toBe(result)
  expect(a.shows("id:file-0")).toBe(false)
  expect(a.shows("id:photo-0")).toBe(false)
  await a.type(input, "please")
  await a.wait(900)
  expect(a.value(input)).toBe(result + "please")
  expect(predictions(a).some(r => r.body?.includes("repo-other"))).toBe(false)
  expect(JSON.stringify(a.storage()).includes("repo-other")).toBe(false)
  expect(send(a).length).toBe(0)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.value(input)).toBe("")
  await a.press("id:session-one")
  await a.waitFor("text:First session")
  await a.waitUntil(() => a.enabled("id:send"))
  expect(a.value(input)).toBe(result + "please")
  await a.press("id:send")
  await a.waitUntil(() => send(a).length === 1)
  const body = JSON.parse(send(a)[0].body!)
  expect(body.message).toBe(result + "please")
  expect(body.images?.length ?? 0).toBe(0)
  expect(body.session_id).toBe("one")
})

test("a drop leaves selected text intact and uses the end of the selection", async () => {
  const a = await start()
  await a.type(input, "A🌿B!")
  // Only AppKit interprets movement and Undo in a native text field.
  const native = await a.screenshot().then(() => true, error => {
    if (!String(error).includes("a screenshot needs a real platform")) throw error
    return false
  })
  await a.keyboard.press("left")
  await a.keyboard.press("shift+left")
  await a.dropFiles(input, [document])
  expect(a.shows(accept)).toBe(true)
  await a.press(accept)
  await a.waitUntil(() => a.value(input) !== "A🌿B!")
  expect(a.value(input)).toBe(native ? "A🌿B @docs/设计 文档@v2.md !" : "A🌿B! @docs/设计 文档@v2.md ")
  if (native) {
    await a.keyboard.press("meta+z")
    expect(a.value(input)).toBe("A🌿B!")
  }
  expect(send(a).length).toBe(0)
})

test("a path review is cancelled by navigation, edits and explicit cancellation", async () => {
  const a = await start()
  await a.type(input, "Draft")
  for (const action of ["cancel", "edit", "navigate"]) {
    await a.dropFiles(input, [sibling])
    expect(a.shows(accept)).toBe(true)
    if (action === "cancel") await a.press(cancel)
    else if (action === "edit") await a.type(input, " continuation")
    else {
      await a.press("id:session-two")
      await a.waitFor("text:Second session")
      expect(a.value(input)).toBe("")
    }
    expect(a.shows(accept)).toBe(false)
  }
  await a.press("id:session-one")
  await a.waitFor("text:First session")
  expect(a.value(input)).toBe("Draft continuation")
  expect(send(a).length).toBe(0)
})

test("the owner and the receiving workspace are checked before insertion", async () => {
  let moved = false
  const a = await start(() => ({ headers: { etag: '"1"' },
    body: { session: moved ? { ...session, workspace_path: "/changed" } : session } }))
  await a.type(input, "Keep")
  await a.dropFiles(input, [document])
  expect(a.shows(accept)).toBe(true)
  moved = true
  await a.press(accept)
  await a.waitUntil(() => !a.shows(accept))
  expect(a.value(input)).toBe("Keep")
  expect(send(a).length).toBe(0)
})

test("local drops skip links, control characters, composition and text-only editors", async () => {
  const a = await start()
  await a.type(input, "Keep")
  await a.dropFiles(input, ["https://example.org/", "file:///tmp/x%0Dy"])
  expect(a.shows(accept)).toBe(false)
  await a.compose(input, "zhong")
  await a.dropFiles(input, [document])
  expect(a.shows(accept)).toBe(false)
  await a.compose(input, "")
  await a.press("id:local-chat")
  await a.dropFiles(input, [document])
  expect(a.shows(accept)).toBe(false)
  expect(send(a).length).toBe(0)
})

test("local reference formatting preserves the exact path boundary and rejects ambiguous URLs", () => {
  expect(pathReferences([
    "file:///repo/my%20path.txt", "file:///repo-other/doc", "file://localhost/repo/foo%23%3F",
    "file:///repo/.env", "file:///repo/%2e%2e/secret", "file:///repo/..", "file:///repo/a%2fb",
    "file:///tmp/a%5Cb", "file:///tmp/%E2%80%AEtxt", "file:///tmp/%00", "file://other/repo/name",
    "file:///tmp/incomplete%", "file:///tmp/hash#part", "file:///tmp/a?x", "https://example.org/",
    "file:////etc", "file:relative",
  ], "/repo/")).toEqual(["@my path.txt", "@/repo-other/doc", "@foo#?", "@.env"])
  expect(pathReferences(["file:///tmp/path"], "")).toEqual(["@/tmp/path"])
  expect(pathReferences(["file:///tmp/path"], "/")).toEqual(["@tmp/path"])
  expect(pathReferences(new Array(101).fill(document), "/repo")).toEqual([])
  expect(referenceInsertion("A🌿B!", 4, ["@leaf"])?.text).toBe("A🌿B @leaf !")
  expect(referenceInsertion("A🌿B!", 2, ["@leaf"])).toBe(undefined)
  expect(referenceInsertion("A  B", 1, ["@leaf"])?.text).toBe("A @leaf  B")
})

test("an inserted path is not a prediction, an automatic saved draft or a queued upload", async () => {
  const a = await composerApp("", {}, {}, undefined, "c1".repeat(16))
  await a.waitUntil(() => a.enabled(input))
  await a.dropFiles(input, [document])
  await a.waitFor(accept)
  await a.press(accept)
  await a.waitUntil(() => !!a.value(input))
  expect(a.value(input)).toBe("@/tmp/repo/docs/设计 文档@v2.md ")
  await a.type(input, " inspect")
  await a.wait(1050)
  expect(predictions(a).length).toBe(0)
  expect(JSON.stringify(a.storage()).includes("repo/docs")).toBe(false)
  expect(send(a).length).toBe(0)
})

for (const action of ["edit", "leave", "cancel", "revoked"]) test("a pending insertion cannot outlive " + action, async () => {
  let verify = false, requested = false
  const a = await composerApp("one", {
    [current]: { headers: { etag: '"1"' }, body: { session } },
    [api + "bootstrap"]: () => {
      if (!verify) return bootstrap
      requested = true
      return action === "revoked" ? { status: 403 } : { ...bootstrap, delay: 480 }
    },
  })
  await a.waitFor("text:First session")
  await a.type(input, "old")
  await a.dropFiles(input, [document])
  await a.waitFor(accept)
  expect(a.enabled("id:send")).toBe(false)
  verify = true
  await a.press(accept)
  await a.waitUntil(() => requested)
  if (action === "leave") await a.press("id:session-two")
  if (action === "edit") await a.type(input, " next")
  if (action === "cancel") await a.press(cancel)
  await a.wait(650)
  expect(a.shows(accept)).toBe(false)
  expect(a.value(input)).toBe(action === "leave" ? "" : action === "edit" ? "old next" : "old")
  expect(send(a).length).toBe(0)
})

test("undo of a full deletion never exposes the restored path to predictions or automatic saving", async () => {
  const a = await composerApp("one", {}, {}, undefined, "c1".repeat(16))
  await a.waitFor("text:First session")
  await a.dropFiles(input, [sibling])
  await a.press(accept)
  await a.waitUntil(() => !!a.value(input))
  const native = await a.screenshot().then(() => true, error => {
    if (!String(error).includes("a screenshot needs a real platform")) throw error
    return false
  })
  if (native) {
    // Reopen to separate the original insertion from the field's Undo group.
    await a.press("id:session-two")
    await a.waitFor("text:Second session")
    await a.press("id:session-one")
    await a.waitFor("text:First session")
    expect(a.value(input)).toBe("@/tmp/repo-other/a.txt ")
    await a.type(input, " note")
    await a.keyboard.press("meta+a")
    await a.keyboard.press("backspace")
    expect(a.value(input)).toBe("")
    await a.keyboard.press("meta+z")
    expect(a.value(input)?.includes("repo-other")).toBe(true)
  } else {
    await a.clear(input)
    await a.type(input, "@/tmp/repo-other/a.txt ")
  }
  await a.wait(920)
  expect(predictions(a).length).toBe(0)
  expect(JSON.stringify(a.storage()).includes("repo-other")).toBe(false)
  expect(send(a).length).toBe(0)
})

test("recalling history cannot lose the original draft to a path drop", async () => {
  const a = await composerApp("one", {
    [api + "history/one"]: { body: { session_id: "one", messages: [
      { id: "sent", role: "user", created_at: root.created_at, content: "Earlier question" },
    ] } },
  }, {}, undefined, "c1".repeat(16))
  await a.waitFor("text:First session")
  await a.type(input, "Unsent draft")
  await a.press("id:sent")
  await a.waitFor("id:history-entry-0")
  await a.press("id:history-entry-0")
  await a.dropFiles(input, [sibling])
  expect(a.shows(accept)).toBe(false)
  expect(a.value(input)).toBe("Earlier question")
  await a.press("id:sent")
  await a.press("id:history-restore")
  expect(a.value(input)).toBe("Unsent draft")
  await a.dropFiles(input, [sibling])
  await a.waitFor(accept)
  await a.press(accept)
  await a.waitUntil(() => a.value(input)?.includes("repo-other") === true)
  expect(a.value(input)).toBe("Unsent draft @/tmp/repo-other/a.txt ")
  expect(send(a).length).toBe(0)
})

test("a composing editor cannot prevent the next chat from accepting a drop", async () => {
  const a = await start()
  await a.type(input, "first")
  await a.compose(input, "zhong")
  await a.dropFiles(input, [sibling])
  expect(a.shows(accept)).toBe(false)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.value(input)).toBe("")
  await a.dropFiles(input, [sibling])
  expect(a.shows(accept)).toBe(true)
  await a.press(accept)
  await a.waitUntil(() => !!a.value(input))
  expect(a.value(input)).toBe("@/tmp/repo-other/a.txt ")
  expect(send(a).length).toBe(0)
})
