import { expect, test, type App } from "nsh/test"
import { api, bootstrap, composerApp, root, supervisor, supervisorRoutes } from "./composerHarness"
import { retentionKey } from "./DraftStorage"
import { archiveLimit } from "./zipText"
import { fileDraft } from "./fileDraft"

const encode = (s: string) => new TextEncoder().encode(s)
const file = { name: "source.ts", data: encode("const secret = 'local'\n```") }
// Python zipfile fixture: deflated UTF-8 source, private.json, a non-text
// photo, and a stored notes.md. No picker or file outside the test is used.
const zip = {
  name: "source.zip",
  data: globalThis.Buffer.from(
    "UEsDBBQAAAgIAAAAIQCnVH5SEgAAABAAAAAPAAAA5Luj56CBL2hlbGxvLnRzS87PKy5RKEvMKU1VsFUwMQIAUEsDBBQAAAAIAAAAIQAs/UCnEAAAAA4AAAAMAAAAcHJpdmF0ZS5qc29uS8nPK9EtTs1L0S3JyCwGAFBLAwQUAAAACAAAACEA4taIDQgAAAAGAAAACQAAAHBob3RvLnBuZ8tMz8svSgUAUEsDBBQAAAAAAAAAIQBdtDd8BAAAAAQAAAAIAAAAbm90ZXMubWR0YWlsUEsBAhQDFAAACAgAAAAhAKdUflISAAAAEAAAAA8AAAAAAAAAAAAAAIABAAAAAOS7o+eggS9oZWxsby50c1BLAQIUAxQAAAAIAAAAIQAs/UCnEAAAAA4AAAAMAAAAAAAAAAAAAACAAT8AAABwcml2YXRlLmpzb25QSwECFAMUAAAACAAAACEA4taIDQgAAAAGAAAACQAAAAAAAAAAAAAAgAF5AAAAcGhvdG8ucG5nUEsBAhQDFAAAAAAAAAAhAF20N3wEAAAABAAAAAgAAAAAAAAAAAAAAIABqAAAAG5vdGVzLm1kUEsFBgAAAAAEAAQA5AAAANIAAAAAAA==",
    "base64",
  ),
}
const writes = (a: App) => a.requests().filter((r) => r.url === api + "chat")
async function attach(a: App) {
  await a.waitUntil(() => a.enabled("id:attach-file"))
  a.onPick(() => [file])
  await a.press("id:attach-file")
  await a.waitFor("id:file-confirm")
  await a.press("id:file-confirm")
  await a.waitFor("id:file-0")
}

const discardFiles = "id:forget-disabled-files"

async function stagedFile(options: { imported?: boolean; guest?: boolean; lostReceipt?: boolean } = {}) {
  let detail: number | "run" = 200
  const a = await composerApp("one", {
    [api + "sessions/one"]: () => typeof detail === "number" && detail !== 200 ? { status: detail } :
      { headers: { etag: '"1"' }, body: { session: { ...root, is_running: detail === "run" } } },
    [api + "runs/active"]: { status: 403 },
    [api + "bootstrap"]: options.guest ? { status: 403 } : bootstrap,
    ...options.lostReceipt ? { ["POST " + api + "chat"]: { error: "lost" } } : {},
  }, {}, options.imported ? "./ImportedChatFixture.tsx" : undefined, "ab".repeat(16), true)
  const blocked = options.imported ? "text:Return blocked" : "text:blocked"
  await a.waitFor("text:First session")
  await attach(a)
  await a.waitFor(blocked)
  function hidden() {
    expect(a.shows("id:file-0")).toBe(false)
    expect(a.shows("id:remove-file-0")).toBe(false)
    expect(a.shows("id:preview-content")).toBe(false)
    expect(a.texts().some(t => t.includes(file.name) || t.includes("const secret"))).toBe(false)
  }
  async function refresh(status: typeof detail, ready = "id:file-0") {
    detail = status
    await a.press(options.imported ? "id:refresh-imported" : "id:refresh-current")
    if (status === 200) return a.waitFor(ready)
    await a.waitFor("text:Bamboo 返回 HTTP " + (status === "run" ? 403 : status))
    expect(a.shows(blocked)).toBe(true)
    hidden()
  }
  return { a, refresh, hidden }
}

for (const status of [403, 404]) {
  test("inaccessible files · only explicit local removal unblocks return · " + status, async () => {
    const { a, refresh, hidden } = await stagedFile({ imported: true })
    const caption = status === 404 ? "Keep my caption" : ""
    if (caption) await a.type("id:message-input", caption)
    await refresh(status)
    const requests = a.requests().length
    expect(a.shows(discardFiles)).toBe(true)
    await a.press(discardFiles)
    await a.waitFor("id:cancel")
    hidden()
    await a.press("id:cancel")
    expect(a.shows("text:Return blocked")).toBe(true)
    await a.press(discardFiles)
    await a.waitFor("id:confirm")
    await a.press("id:confirm")
    await a.waitUntil(() => !a.shows(discardFiles))
    expect(a.value("id:message-input")).toBe(caption)
    if (caption) {
      expect(a.shows("text:Return blocked")).toBe(true)
      await a.clear("id:message-input")
    }
    await a.waitFor("text:Return ready")
    hidden()
    expect(a.requests().length).toBe(requests)
    expect(a.requests().some(r => r.method !== "GET")).toBe(false)
    expect(a.storage()[retentionKey]).toBe(undefined)
  })
}

test("inaccessible files · same login needs a fresh denial on return, another login cannot discard", async () => {
  const { a, refresh, hidden } = await stagedFile()
  await refresh(403)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows(discardFiles)).toBe(false)
  await a.press("id:session-one")
  await a.waitFor("text:Bamboo 返回 HTTP 403")
  expect(a.shows(discardFiles)).toBe(true)
  await a.press("id:host-exit")
  await a.press("id:host-return")
  await a.waitFor("text:handshakes-1")
  await a.waitFor("text:Bamboo 返回 HTTP 403")
  expect(a.shows(discardFiles)).toBe(false)
  hidden()
  await refresh(200)
})

test("inaccessible files · an outage, unauthenticated response or failed run lookup cannot authorize removal", async () => {
  const { a, refresh } = await stagedFile()
  for (const status of [401, 503, "run"] as const) {
    await refresh(status)
    expect(a.shows(discardFiles)).toBe(false)
    await refresh(200)
  }
})

for (const status of [401, 403]) test("inaccessible files · losing access during preview closes it without consuming the local file · " + status, async () => {
  let deny = false, release: (() => void) | undefined
  const a = await composerApp("one", {
    [api + "sessions/one"]: async () => {
      if (!deny) return { headers: { etag: '"1"' }, body: { session: root } }
      await new Promise<void>(resolve => { release = resolve })
      return { status }
    },
  })
  await a.waitFor("text:First session")
  await attach(a)
  deny = true
  await a.press("id:refresh-current")
  await a.waitUntil(() => !!release)
  try {
    await a.press("id:file-0")
    await a.waitFor("id:preview-content")
  } finally {
    release!()
  }
  await a.waitFor("text:Bamboo 返回 HTTP " + status)
  expect(a.shows("id:preview-content")).toBe(false)
  expect(a.shows(discardFiles)).toBe(status === 403)
  deny = false
  await a.press("id:refresh-current")
  await a.waitFor("id:file-0")
  expect(a.shows(discardFiles)).toBe(false)
  expect(a.requests().some(r => r.method !== "GET")).toBe(false)
})

test("inaccessible files · a guest cannot discard without a verified session", async () => {
  const { a, refresh } = await stagedFile({ guest: true })
  await refresh(404)
  expect(a.shows(discardFiles)).toBe(false)
  await refresh(200)
})

test("inaccessible files · a pending receipt stays separate from an unsent file", async () => {
  const { a, refresh } = await stagedFile({ lostReceipt: true })
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("id:check-delivery")
  await refresh(403)
  expect(a.shows(discardFiles)).toBe(false)
  await refresh(200)
  await a.waitFor("id:check-delivery")
  expect(a.requests().filter(r => r.method === "POST").length).toBe(1)
})

test("inaccessible files · local removal leaves the explicit saved copy and image intact", async () => {
  const { a, refresh } = await stagedFile()
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await a.waitUntil(() => a.enabled("id:save-draft"))
  await a.press("id:save-draft")
  await a.waitFor("id:forget-draft")
  const saved = a.storage()[retentionKey]
  expect(saved.includes(file.name)).toBe(true)
  await refresh(404)
  await a.press(discardFiles)
  await a.waitFor("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows(discardFiles))
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.shows("text:blocked")).toBe(true)
  expect(a.storage()[retentionKey]).toBe(saved)
  await refresh(200, "id:forget-draft")
  expect(a.shows("id:file-0")).toBe(false)
  await a.press("id:remove-photo-0")
  await a.waitUntil(() => a.enabled("id:restore-draft"))
  await a.press("id:restore-draft")
  await a.waitFor("id:file-0")
  await refresh(403)
  expect(a.shows(discardFiles)).toBe(true)
  expect(a.storage()[retentionKey]).toBe(saved)
  expect(a.requests().some(r => r.method !== "GET")).toBe(false)
})

test("the welcome composer cancels, previews, reopens and removes a local file without a grant or a send", async () => {
  const a = await composerApp("", {}, {}, "./App.tsx")
  await a.waitUntil(() => a.enabled("id:attach-file"))
  await a.type("id:message-input", "/tmp/never-read.ts")
  expect(a.picks().length).toBe(0)
  a.onPick(() => null)
  await a.press("id:attach-file")
  expect(a.picks()[0].kind).toBe("files")
  expect(a.picks()[0].multiple).toBe(false)
  expect(a.picks()[0].maxSize).toBe(archiveLimit)
  expect(a.shows("id:review-file")).toBe(false)
  a.onPick(() => [file])
  await a.press("id:attach-file")
  await a.waitFor("id:preview-content")
  await a.press("id:file-cancel")
  expect(a.shows("id:file-0")).toBe(false)
  await attach(a)
  await a.press("id:file-0")
  await a.waitFor("id:preview-content")
  expect(a.shows("id:file-confirm")).toBe(false)
  await a.press("id:file-cancel")
  await a.press("id:remove-file-0")
  expect(a.value("id:message-input")).toBe("/tmp/never-read.ts")
  expect(a.shows("id:file-0")).toBe(false)
  expect(writes(a).length).toBe(0)
  expect(JSON.stringify(a.requests()).includes("secret")).toBe(false)
})

test("ZIP sends only explicitly reviewed members, keeping source names and excluding prediction and local recovery", async () => {
  const a = await composerApp()
  await a.waitUntil(() => a.enabled("id:attach-file"))
  a.onPick(() => [zip])
  await a.press("id:attach-file")
  await a.waitFor("id:zip-entry-0")
  expect(a.shows("id:zip-entry-3")).toBe(false)
  expect(a.enabled("id:file-preview")).toBe(false)
  await a.press("id:zip-entry-2")
  await a.press("id:zip-entry-0")
  await a.press("id:file-preview")
  await a.waitFor("text:source.zip/notes.md")
  await a.press("id:file-next")
  await a.waitFor("text:source.zip/代码/hello.ts")
  await a.waitFor("text:const value = 42")
  await a.press("id:file-back")
  await a.press("id:zip-entry-2")
  await a.press("id:file-preview")
  await a.waitFor("text:source.zip/代码/hello.ts")
  await a.press("id:file-confirm")
  await a.waitFor("id:file-0")
  await a.type("id:message-input", "review")
  await a.wait(850)
  expect(JSON.stringify(a.requests()).includes("const value")).toBe(false)
  expect(JSON.stringify(a.storage()).includes("const value")).toBe(false)
  expect(a.value("id:message-input")).toBe("review")
  await a.press("id:send")
  await a.waitUntil(() => writes(a).length === 1 && !a.shows("id:file-0"))
  const body = JSON.parse(writes(a)[0].body!)
  expect(body.message).toBe('review\n\n[File] "source.zip/代码/hello.ts"\n```text\nconst value = 42\n```')
  expect(body.workspace_path).toBe(undefined)
  expect(body.images).toBe(undefined)
  expect(body.expected_root_mode).toBe(undefined)
  expect(JSON.stringify(a.requests()).includes("dont-send-this")).toBe(false)
})

test("a reviewed file stays with its actor and a failed send retries the same id and mode condition", async () => {
  let attempt = 0
  const a = await composerApp("one", {
    ["POST " + api + "chat"]: (r) => {
      const value = JSON.parse(r.body!)
      return { body: { session_id: "one", message_id: ++attempt > 1 ? value.message_id : "other", status: "accepted" } }
    },
  })
  await a.waitFor("text:First session")
  await attach(a)
  await a.press("id:session-two")
  await a.waitFor("text:Second session")
  expect(a.shows("id:file-0")).toBe(false)
  await a.press("id:session-one")
  await a.waitFor("id:file-0")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitFor("text:无法确认消息归属")
  expect(a.shows("id:file-0")).toBe(true)
  await a.press("id:send")
  await a.waitUntil(() => writes(a).length === 2 && !a.shows("id:file-0"))
  const payload = JSON.parse(writes(a)[0].body!)
  expect(payload.session_id).toBe("one")
  expect(payload.message).toBe("[File] \"source.ts\"\n````text\nconst secret = 'local'\n```\n````")
  expect(payload.expected_root_mode).toEqual({ birth_token: root.root_mode_birth_token, epoch: 7, tool_authority_revision: 16 })
  expect(JSON.parse(writes(a)[1].body!)).toEqual(payload)
})

test("identity recycling before admission fails closed and never moves the attachment to the replacement", async () => {
  let changed = false
  const a = await composerApp("one", {
    [api + "sessions/one"]: () => ({
      headers: { etag: '"2"' },
      body: { session: changed ? { ...root, root_mode_birth_token: "55".repeat(32), title: "Replacement" } : root },
    }),
  })
  await a.waitFor("text:First session")
  await attach(a)
  await a.waitUntil(() => a.enabled("id:send"))
  changed = true
  await a.press("id:send")
  await a.waitFor("text:Replacement")
  expect(a.shows("id:file-0")).toBe(false)
  expect(JSON.stringify(a.requests()).includes("secret")).toBe(false)
  expect(writes(a).length).toBe(0)
})

test("malformed or oversized reads preserve the input and never fall back to reading a path", async () => {
  const a = await composerApp()
  await a.waitUntil(() => a.enabled("id:attach-file"))
  await a.type("id:message-input", "/tmp/report.txt")
  a.onPick(() => [{ name: "bad.txt", data: new Uint8Array([0x80]) }])
  await a.press("id:attach-file")
  await a.waitFor("text:无法读取，请选择 UTF-8 文本文件。")
  a.onPick(() => [{ name: "large.md", data: new Uint8Array(2 * 1024 * 1024 + 1) }])
  await a.press("id:attach-file")
  await a.waitFor("text:最多 8 个文件，文本合计不超过 2 MiB。")
  expect(a.value("id:message-input")).toBe("/tmp/report.txt")
  expect(a.shows("id:review-file")).toBe(false)
  expect(writes(a).length).toBe(0)
})

test("denial and late picker results cannot cross sessions, even after returning to the same draft", async () => {
  let report = "", identity = "one"
  const files = fileDraft(() => identity, () => false, (reason) => { report = reason })
  await files.pick(async () => { throw Error("ERR_ACCESS_DENIED /private/secrets") })
  expect(report).toBe("读取被拒绝。请检查权限并重新选择文件。")
  let release: (() => void) | undefined
  const picked = files.pick(async () => {
    await new Promise<void>((resolve) => { release = resolve })
    return [{ name: file.name, status: "read", size: file.data.length, type: "text/plain", file: new File([file.data], file.name) }]
  })
  expect(files.loading()).toBe(true)
  identity = "two"
  files.replace([])
  identity = "one"
  files.replace([])
  release!()
  await picked
  expect(files.pending()).toBe(false)
  expect(files.items()).toEqual([])
  expect(report).toBe("")
})

test("a missing actor precondition disables access and a slash command cannot consume files", async () => {
  const a = await composerApp("one", {
    [api + "sessions/one"]: { headers: { etag: '"1"' }, body: { session: { ...root, root_tool_authority_revision: null } } },
  })
  await a.waitFor("text:First session")
  await a.press("id:attach-file")
  await a.waitFor("text:无法核对该会话身份，请刷新会话或升级 Bamboo。")
  expect(a.picks().length).toBe(0)
  await a.press("id:new-chat")
  await attach(a)
  await a.type("id:message-input", "/goal read")
  await a.press("id:send")
  await a.waitFor("text:运行命令前请先移除文件。")
  expect(a.shows("id:file-0")).toBe(true)
  expect(writes(a).length).toBe(0)
  await a.press("id:local-chat")
  await a.waitUntil(() => !a.shows("id:attach-file"))
})

test("a ticket reply and reviewed local files cannot silently share one destination", async () => {
  const a = await composerApp("one")
  await a.waitFor("text:First session")
  await a.press("id:ticket")
  await a.waitFor("id:ticket-reference")
  expect(a.enabled("id:attach-file")).toBe(false)
  await a.press("id:clear-ticket-reference")
  await attach(a)
  await a.press("id:ticket")
  await a.waitFor("text:引用工单前请先移除文件。")
  expect(a.shows("id:ticket-reference")).toBe(false)
  await a.press("id:remove-file-0")
  expect(writes(a).length).toBe(0)
})

const bound = { available: true, readable: true, mutation_enabled: true, binding: { supervisor_session_id: supervisor } }
for (const [state, scope] of [
  ["bound", bound], ["unknown", {}],
  ["inconsistent", { ...bound, available: false, readable: false, mutation_enabled: false,
    availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" } }],
] as const) {
  test("an Ultra Supervisor with " + state + " ticket scope keeps reviewed files local", async () => {
    let repaired = false
    const a = await composerApp(supervisor, {
      ...supervisorRoutes(true, scope),
      [api + "tickets/scope"]: () => ({ body: repaired ? bound : scope }),
    })
    await a.waitFor("text:Supervisor")
    await attach(a)
    await a.type("id:message-input", "Read this")
    expect(a.requests().some(r => r.url === api + "tickets/scope")).toBe(false)
    await a.press("id:send")
    await a.waitUntil(() => a.shows("text:无法确认为普通对话。请切换为标准模式或使用其他会话。草稿已保留。") || writes(a).length > 0)
    expect(writes(a).length).toBe(0)
    expect(JSON.stringify(a.requests()).includes("secret")).toBe(false)
    expect(a.value("id:message-input")).toBe("Read this")
    await a.press("id:remove-file-0")
    expect(a.shows("id:file-0")).toBe(false)
    if (state === "inconsistent") {
      // Removing a file does not resolve a disabled but still bound ticket target.
      await a.press("id:send")
      await a.waitFor("text:无法确认工单发送目标。请核对会话和工单后重试。")
      expect(writes(a).length).toBe(0)
      expect(a.value("id:message-input")).toBe("Read this")
      repaired = true
    }
    await a.press("id:send")
    await a.waitUntil(() => writes(a).length === 1)
    const sent = JSON.parse(writes(a)[0].body!)
    expect(sent.expected_root_mode).toBe(undefined)
    expect(sent.message).toBe("Read this")
    expect(JSON.stringify(a.requests()).includes("secret")).toBe(false)
  })
}

for (const state of ["standard", "disabled", "uninitialized"]) {
  test("a Supervisor with " + state + " ordinary input sends files with the Root precondition", async () => {
    const ultra = state !== "standard"
    const scope = ultra ? {
      available: false, readable: false, mutation_enabled: state !== "disabled",
      availability: { kind: state, reason_code: state === "disabled" ? "ticket_mutation_disabled" : "scope_uninitialized" },
    } : bound
    const a = await composerApp(supervisor, supervisorRoutes(ultra, scope))
    await a.waitFor("text:Supervisor")
    await attach(a)
    await a.press("id:send")
    await a.waitUntil(() => writes(a).length === 1)
    expect(a.requests().filter(r => r.url === api + "tickets/scope").length).toBe(ultra ? 1 : 0)
    expect(JSON.parse(writes(a)[0].body!).expected_root_mode.birth_token).toBe(root.root_mode_birth_token)
  })
}

test("a late policy change while verifying the owner keeps a saved first photo unsent", async () => {
  let reads = 0, preflight = false
  const a = await composerApp("", {
    [api + "execute/defaults"]: () => {
      reads++
      return { body: { provider: "local", model: "alpha", default_session_permission_mode: "bypass" } }
    },
    [api + "bootstrap"]: () => {
      if (reads < 2) return bootstrap
      preflight = true
      return { ...bootstrap, delay: 1200 }
    },
  }, {}, undefined, "8a".repeat(16), true)
  await a.waitFor("text:仅强制确认")
  await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
  await a.waitFor("id:photo-0")
  await a.waitUntil(() => a.enabled("id:save-draft"))
  await a.press("id:save-draft")
  await a.waitUntil(() => a.shows("id:forget-draft") && a.enabled("id:send"))
  const saved = a.storage()[retentionKey]
  const requests = () => a.requests().filter(r => r.method === "POST" && r.url.endsWith("/api/v1/chat"))
  await a.press("id:send")
  await a.waitUntil(() => preflight)
  await a.press("id:host-auto")
  await a.waitUntil(() => !!requests().length || a.shows("text:草稿已更改，请重新核对。"))
  expect(requests().length).toBe(0)
  expect(a.shows("id:photo-0")).toBe(true)
  expect(a.shows("id:check-delivery")).toBe(false)
  expect(a.storage()[retentionKey]).toBe(saved)
  await a.waitFor("text:按需确认")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => requests().length === 1)
  expect(JSON.parse(requests()[0].body!).permission_mode).toBe("default")
})

const permissionWarning = "无法确认新会话权限。草稿已保留，请核对权限后重试。"

for (const kind of ["file", "photo"] as const) for (const change of ["auto", "default", "unavailable", "same"] as const) {
  test("the first " + kind + " checks inherited permission before uploading · " + change, async () => {
    const defaults = api + "execute/defaults"
    let pending = false
    const a = await composerApp("", {
      [defaults]: () => pending && change === "unavailable" ? { status: 503 } : {
        body: { provider: "local", model: "alpha", default_session_permission_mode: pending && change !== "same" ? change : "bypass" },
      },
    })
    await a.waitFor("text:仅强制确认")
    if (kind === "file") await attach(a)
    else {
      await a.paste("id:message-input", { files: ["./fixtures/icon.png"] })
      await a.waitFor("id:photo-0")
    }
    await a.type("id:message-input", "Keep this")
    await a.waitUntil(() => a.enabled("id:send"))
    pending = true
    await a.press("id:send")
    await a.waitUntil(() => !!writes(a).length || a.shows("text:" + permissionWarning))
    if (change !== "same") {
      expect(writes(a).length).toBe(0)
      expect(a.shows("id:check-delivery")).toBe(false)
      expect(a.shows("id:" + kind + "-0")).toBe(true)
      expect(a.value("id:message-input")).toBe("Keep this")
      if (change === "unavailable") pending = false
      else {
        await a.waitFor("text:按需确认")
        if (kind === "file") {
          expect(a.enabled("id:send")).toBe(false)
          await a.press("id:file-0")
          await a.waitFor("text:仅适用于下一个会话 · 按需确认")
          await a.press("id:file-confirm")
        }
      }
      await a.waitUntil(() => a.enabled("id:send"))
      await a.press("id:send")
      await a.waitUntil(() => writes(a).length === 1)
    }
    const inherited = change === "same" || change === "unavailable"
    expect(JSON.parse(writes(a)[0].body!).permission_mode).toBe(inherited ? undefined : "default")
    expect(a.requests().filter(r => r.url === defaults).length).toBe(change === "unavailable" ? 3 : 2)
  })
}

test("changing the first message permission needs another file review", async () => {
  const a = await composerApp()
  await a.waitUntil(() => a.enabled("id:attach-file"))
  await attach(a)
  await a.press("id:permission")
  await a.waitFor("id:permissions-bypass")
  await a.press("id:permissions-bypass")
  await a.waitFor("text:仅强制确认")
  expect(a.enabled("id:send")).toBe(false)
  expect(writes(a).length).toBe(0)
  await a.press("id:file-0")
  await a.waitFor("text:确认发送目标")
  await a.press("id:file-confirm")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => writes(a).length === 1)
  expect(JSON.parse(writes(a)[0].body!).permission_mode).toBe("bypass")
  expect(a.requests().filter(r => r.url === api + "execute/defaults").length).toBe(1)
})

for (const [field, replacement] of [
  ["provider", { provider: "other", model: "beta" }],
  ["workspace", { workspace_path: "/different" }],
  ["authority", { root_tool_authority_revision: 17 }],
  ["permission", { permission_mode: "bypass" }],
  ["inheritance", { supervisor_dispatch_inherits_permission_mode: true }],
] as const) test("a changed " + field + " needs a new review before sending a file", async () => {
  let changed = false
  const a = await composerApp("one", {
    [api + "sessions/one"]: () => ({
      headers: { etag: '"2"' },
      body: { session: changed ? { ...root, ...replacement } : root },
    }),
  })
  await a.waitFor("text:First session")
  await attach(a)
  changed = true
  await a.press("id:send")
  await a.waitUntil(() => !!writes(a).length || a.shows("text:请打开标记的文件，重新核对发送目标。"))
  expect(writes(a).length).toBe(0)
  expect(a.enabled("id:send")).toBe(false)
  await a.press("id:file-0")
  await a.waitFor("text:确认发送目标")
  if (field === "permission") expect(a.shows("text:当前会话 · 仅强制确认")).toBe(true)
  if (field === "inheritance") expect(a.shows("text:此 Supervisor 及其新建的执行会话 · 按需确认")).toBe(true)
  await a.press("id:file-confirm")
  await a.waitUntil(() => a.enabled("id:send"))
  await a.press("id:send")
  await a.waitUntil(() => writes(a).length === 1)
})
