import { expect, open, test } from "nsh/test"
import type { BrowserState } from "../../src/services/browser/types"
import { browserBridge, browserTarget } from "./BrowserBridge"
import { readyVersion, shutdownHost } from "./DesktopEngine"
import { acceptQuit, desktopQuit, updateController } from "./DesktopUpdates"
import { admitEngine, revokeEngine, browserAccess, browserEnabled, managedOrigin } from "./Transport"

const token = "ab".repeat(32),
  socket = "/tmp/bamboo-" + "cd".repeat(16) + "/browser.sock"
const tab = "ab".repeat(12),
  extension = "de".repeat(32)
const page: BrowserState = {
  page_epoch: 16,
  frame_seq: 1,
  storage_shared: true,
  profile_mode: "shared",
  url: "https://example.test/path",
  title: "Example",
  active_tab_id: tab,
  can_go_back: false,
  can_go_forward: false,
  viewport: { width: 820, height: 450 },
}
test("strict managed host handshake distinguishes v1 and v2 and only exposes the version", () => {
  const line = "lotus-ready-v2 2026.12.4 " + token + " " + socket
  expect(readyVersion(line)).toBe("2026.12.4")
  expect(readyVersion("lotus-ready-v1 2026.12.4")).toBe("2026.12.4")
  for (const bad of [
    line + " extra",
    line + "\n",
    line.replace(token, token.toUpperCase()),
    line.replace(token, token.slice(1)),
    line.replace("/tmp/", "/private/tmp/"),
    line.replace("browser.sock", "../browser.sock"),
    line.replace("v2", "v1"),
    line.replace("-" + "cd".repeat(16), "-a"),
    line.replace("v2", "v3"),
  ]) {
    expect(!!readyVersion(bad)).toBe(false)
  }
})
test("shared browser tools refuse unknown identity, profile, stale tabs and untrusted sites", () => {
  for (const url of ["https://example.test/path", "http://127.0.0.1:9912", "http://localhost:9912", "http://[::1]/"]) {
    expect(!!browserTarget("one", { ...page, url })).toBe(true)
  }
  for (const url of [
    "http://example.test",
    "https://user:pass@example.test",
    "https://invalid\\@localhost/",
    "file:///tmp/hi",
    "http://127.0.0.1.evil.test/",
    "about:blank",
    "https://host/\nq",
    "https://ex.test/" + "中".repeat(3200),
  ]) {
    expect(browserTarget("one", { ...page, url })).toBe(null)
  }
  for (const change of [
    { pending_dialog: {} },
    { page_epoch: 0 },
    { page_epoch: 1.5 },
    { active_tab_id: "" },
    { active_tab_id: "cd".repeat(16) },
    { storage_shared: false },
    { profile_mode: "clean" },
    { storage_shared: undefined },
    { tabs: [] },
    { tabs: [{ tab_id: tab, active: false, url: page.url }] },
    { tabs: [{ tab_id: tab, active: true, url: "https://other.test/" }] },
  ])
    expect(browserTarget("one", { ...page, ...change } as BrowserState)).toBe(null)
  expect(browserTarget("one\nextra", page)).toBe(null)
  expect(browserTarget("中".repeat(86), page)).toBe(null)
})
test("browser helper sends one scoped line, validates results and drops revoked credentials", async () => {
  const writes: string[] = []
  let result = JSON.stringify({
    ok: true,
    extensions: [{ id: extension, name: "Inspector", version: "1.2.3" }],
    restart: true,
  })
  const bridge = browserBridge(token, socket, async (line) => {
    writes.push(line)
    return result + "\n"
  })
  const remote = "https://remote.example.test"
  admitEngine()
  expect(browserEnabled(managedOrigin)).toBe(false)
  expect(browserEnabled(remote)).toBe(true)
  expect(browserAccess(managedOrigin)).toBe(null)
  admitEngine(bridge)
  expect(browserAccess(remote)).toBe(null)
  expect(browserEnabled(managedOrigin)).toBe(true)
  const request = browserAccess(managedOrigin)!
  const signal = new AbortController().signal
  const list = () => request("one", page, { action: "list" }, "fr-FR", signal)
  expect(await list()).toEqual(JSON.parse(result))
  expect(writes[0].split("\n").length).toBe(2)
  expect(JSON.parse(writes[0])).toEqual({
    action: "list",
    token,
    socket,
    session_id: "one",
    active_tab_id: tab,
    page_epoch: 16,
    url: page.url,
    locale: "fr-FR",
  })
  await request("one", page, { action: "remove", extension_id: extension }, "zh-CN", signal)
  expect(JSON.parse(writes[1]).extension_id).toBe(extension)
  await request("one", page, { action: "remove", extension_id: "invalid" }, "zh-CN", signal)
  expect(writes.length).toBe(2)
  const cleanPage = { ...page, profile_mode: "clean" as const, storage_shared: false }
  const copy = () => request("one", cleanPage, { action: "copy" }, "zh-CN", signal)
  expect(browserTarget("one", cleanPage)).toBe(null)
  result = JSON.stringify({ ok: true, text: "中文\nLotus", ignored: "private" })
  expect(await copy()).toEqual({ ok: true, text: "中文\nLotus" })
  expect(JSON.parse(writes[2]).action).toBe("copy")
  result = JSON.stringify({ ok: true, text: "你".repeat(5500) })
  expect((await copy()).ok).toBe(false)
  result = JSON.stringify({ ok: true, count: 2, cookies: ["private"] })
  expect(await request("one", page, { action: "import" }, "zh-CN", signal)).toEqual({ ok: true, count: 2 })
  result = JSON.stringify({ ok: false, code: "stale", reason: page.url })
  expect(await list()).toEqual({ ok: false, code: "stale" })
  for (result of [
    result + "\n{}",
    "invalid json",
    JSON.stringify({ ok: true, extensions: [{ id: extension, name: token, version: "1" }] }),
    JSON.stringify({ ok: true, extensions: [{ id: "bad", name: "Extension", version: "1" }] }),
  ])
    expect(await list()).toEqual({ ok: false, code: "unavailable" })
  const before = writes.length
  revokeEngine()
  expect(await list()).toEqual({ ok: false, code: "stale" })
  admitEngine(bridge)
  expect(await list()).toEqual({ ok: false, code: "stale" })
  expect(writes.length).toBe(before)
  revokeEngine()
})
test("revocation cancels an in-progress native browser operation", async () => {
  let release = () => {}
  let aborted = false
  admitEngine(
    browserBridge(
      token,
      socket,
      (_, signal) =>
        new Promise<string>((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true
          })
          release = () => resolve(JSON.stringify({ ok: true, count: 5 }))
        }),
    ),
  )
  const task = browserAccess(managedOrigin)!("one", page, { action: "import" }, "en-US", new AbortController().signal)
  revokeEngine()
  release()
  expect(await task).toEqual({ ok: false, code: "stale" })
  expect(aborted).toBe(true)
})
test("app replacement waits for a clean managed exit, and refuses a broken pipe or a timeout", async () => {
  for (const code of [0, null, 1]) {
    const writes: string[] = []
    let done = (value: number | null) => {
      void value
    }
    const pending = shutdownHost({
      write: (command) => writes.push(command),
      onExit: (cb) => {
        done = cb
      },
    })
    expect(writes).toEqual(["shutdown\n"])
    done(code)
    expect(await pending).toBe(code === 0)
  }
  expect(
    await shutdownHost({
      write: () => {
        throw Error()
      },
      onExit: () => {},
    }),
  ).toBe(false)
  expect(await shutdownHost({ write: () => {}, onExit: (done) => done(0) })).toBe(false)
  expect(await shutdownHost({ write: () => {}, onExit: () => {} }, 8)).toBe(false)
})

function updater(drafts?: Parameters<typeof updateController>[3]) {
  const calls: string[] = []
  let blocked = false,
    stop = true,
    fail = false,
    allow = true
  const controller = updateController(
    {
      check: async () => {
        calls.push("check")
        return { version: "1.2.1", canInstall: allow }
      },
      download: async (progress) => {
        calls.push("download")
        progress(0.8)
      },
      stage: async () => {
        calls.push("stage")
        if (fail) throw Error()
      },
      restart: async () => {
        calls.push("restart")
        if (fail) throw Error()
      },
      quit: () => {
        calls.push("quit")
      },
    },
    {
      stop: async () => {
        calls.push("stop")
        return stop
      },
      release: () => calls.push("release"),
    },
    () => blocked,
    drafts,
  )
  return {
    controller,
    calls,
    block: (v: boolean) => {
      blocked = v
    },
    stops: (v: boolean) => {
      stop = v
    },
    failing: (v: boolean) => {
      fail = v
    },
    manual: () => {
      allow = false
    },
  }
}
for (const mode of ["quit", "restart"] as const) {
  test("an old " + mode + " choice expires on re-login during the draft read", async () => {
    let login = 1
    let replace = true
    const u = updater({
      capture: () => {
        const current = login
        return () => current === login
      },
      unsaved: () => false,
      flush: async () => {
        if (replace) login++
        return new Set()
      },
    })
    const c = u.controller
    await c.check()
    await c.download()
    await c.install(mode)
    expect(u.calls).toEqual(["check", "download"])
    expect(c.phase()).toBe("downloaded")
    replace = false
    const oldDialog = c.capture()
    login++
    await c.install(mode, oldDialog)
    expect(u.calls).toEqual(["check", "download"])
    await c.install(mode)
    expect(u.calls).toEqual(["check", "download", "stop", ...(mode === "quit" ? ["stage", "quit"] : ["restart"])])
  })
  test("a saved automatic draft needs a fresh read before " + mode + " and install", async () => {
    let current = Symbol()
    let durable = current
    let fail = false, replace = false
    const u = updater({
      capture: () => () => true,
      unsaved: saved => !!saved && !saved.has(current),
      flush: async () => {
        if (fail) throw Error()
        const read = new Set([durable])
        if (replace) current = Symbol()
        return read
      },
    })
    const c = u.controller
    await c.check()
    await c.download()
    await c.reviewDrafts()
    expect(c.blocked()).toBe(false)
    fail = true
    await c.install(mode)
    expect(c.phase()).toBe("downloaded")
    expect(c.unsaved()).toBe(true)
    expect(c.canRecheck()).toBe(true)
    expect(u.calls).toEqual(["check", "download"])
    fail = false
    await c.reviewDrafts()
    expect(c.blocked()).toBe(false)
    replace = true
    await c.install(mode)
    expect(c.blocked()).toBe(true)
    expect(u.calls).toEqual(["check", "download"])
    replace = false
    durable = current
    await c.reviewDrafts()
    await c.install(mode)
    expect(u.calls).toEqual(["check", "download", "stop", ...(mode === "quit" ? ["stage", "quit"] : ["restart"])])
  })
}

test("an in-memory attachment cannot be verified as automatic text", async () => {
  let reads = 0
  const u = updater({
    capture: () => () => true,
    unsaved: () => true,
    flush: async () => { reads++; return new Set() },
  })
  const c = u.controller
  await c.check()
  await c.download()
  await c.reviewDrafts()
  expect(c.unsaved()).toBe(true)
  expect(c.canRecheck()).toBe(false)
  await c.install("restart")
  await c.install("quit")
  expect(reads).toBe(0)
  expect(u.calls).toEqual(["check", "download"])
})

test("a stale update preview cannot overwrite a failed read or arm a quit hook", async () => {
  const item = Symbol()
  let complete!: (saved: Set<symbol>) => void
  let first = true
  const u = updater({
    capture: () => () => true,
    unsaved: saved => !!saved && !saved.has(item),
    flush: () => {
      if (!first) return Promise.resolve(new Set<symbol>())
      first = false
      return new Promise<Set<symbol>>(resolve => { complete = resolve })
    },
  })
  const c = u.controller
  await c.check()
  await c.download()
  const pending = c.reviewDrafts()
  expect(c.blocked()).toBe(true)
  await c.install("quit")
  await c.reviewDrafts()
  complete(new Set([item]))
  await pending
  expect(c.blocked()).toBe(true)
  await c.install("restart")
  expect(u.calls).toEqual(["check", "download"])
})

for (const first of [false, true]) for (const second of [false, true]) {
  for (const edit of [false, true]) {
    test("overlapping close requests answer the system once · " + [first, second, edit].join("/"), async () => {
      const trail: string[] = []
      let release!: (saved: Set<symbol>) => void
      const gate = new Promise<Set<symbol>>(resolve => { release = resolve })
      let edited = false
      const close = desktopQuit({
        intercept: (_, __, saved) => !!saved && edited,
      }, {
        capture: () => () => true,
        unsaved: () => false,
        flush: () => { trail.push("flush"); return gate },
      }, {
        phase: () => "idle", copying: () => false,
        cancel: () => { trail.push("cancel") }, quit: () => { trail.push("quit") },
      })
      const pending = close.request(first)
      await close.request(second)
      expect(close.pending()).toBe(true)
      expect(trail).toEqual(["flush"])
      edited = edit
      release(new Set())
      await pending
      const reply = !edit ? ["quit"] : first || second ? ["cancel"] : []
      expect(trail).toEqual(["flush", ...reply])
      if (edit) {
        expect(close.pending()).toBe(false)
        edited = false
        await close.request(true)
        expect(trail).toEqual(["flush", ...reply, "flush", "quit"])
      }
    })
  }
}

test("a pending quit can be cancelled by reconnecting, and the next quit still works", async () => {
  const trail: string[] = []
  let login = 1
  let replace = true
  let warning = false
  const close = desktopQuit({
    intercept: (_, __, saved) => {
      if (saved && warning) trail.push("warn")
      return !!saved && warning
    },
  }, {
    capture: () => {
      const visit = login
      return () => visit === login
    },
    unsaved: () => false,
    flush: async () => {
      if (replace) login++
      return new Set()
    },
  }, {
    phase: () => "idle", copying: () => false,
    cancel: () => { trail.push("cancel") }, quit: () => { trail.push("quit") },
  })
  await close.request(true)
  expect(close.pending()).toBe(false)
  expect(trail).toEqual(["cancel"])
  warning = true
  await close.request(false)
  expect(close.pending()).toBe(false)
  expect(trail).toEqual(["cancel", "warn"])
  warning = replace = false
  await close.request(true)
  expect(trail).toEqual(["cancel", "warn", "quit"])
})

test("an interrupted installation releases the pending quit request before a retry", () => {
  let cancelled = 0
  const cancel = () => {
    cancelled++
  }
  expect(acceptQuit(false, "installing", cancel)).toBe(false)
  expect(acceptQuit(false, "stopFailed", cancel)).toBe(true)
  expect(acceptQuit(false, "installFailed", cancel)).toBe(true)
  expect(acceptQuit(true, "installFailed", cancel)).toBe(false)
  expect(cancelled).toBe(1)
})

test("updates check without downloading and arm the quit hook only after host acknowledgement", async () => {
  const u = updater(),
    c = u.controller
  await Promise.all([c.check(), c.check()])
  await c.install("quit")
  expect(c.phase()).toBe("available")
  expect(u.calls).toEqual(["check"])
  await Promise.all([c.download(), c.download()])
  expect(c.progress()).toBe(0.8)
  u.block(true)
  await c.install("quit")
  expect(u.calls).toEqual(["check", "download"])
  u.block(false)
  await Promise.all([c.install("quit"), c.install("restart")])
  expect(u.calls).toEqual(["check", "download", "stop", "stage", "quit"])
})
test("failed shutdown never installs, failed install never quits and releases the local restart lock", async () => {
  const u = updater(),
    c = u.controller
  await c.check()
  await c.download()
  u.stops(false)
  await c.install("restart")
  expect(c.phase()).toBe("stopFailed")
  expect(u.calls).toEqual(["check", "download", "stop", "release"])
  u.stops(true)
  u.failing(true)
  await c.install("quit")
  expect(c.phase()).toBe("installFailed")
  expect(u.calls.slice(-3)).toEqual(["stop", "stage", "release"])
  await c.install("restart")
  expect(c.phase()).toBe("installFailed")
  expect(u.calls.slice(-3)).toEqual(["stop", "restart", "release"])
  expect(u.calls.includes("quit")).toBe(false)
})
test("an unavailable or read-only installation cannot be downloaded or staged", async () => {
  const u = updater(),
    c = u.controller
  u.manual()
  await c.check()
  await c.download()
  await c.install("quit")
  expect(u.calls).toEqual(["check"])
  expect(c.phase()).toBe("manual")
  const disabled = updateController(null, { stop: async () => false, release: () => {} }, () => false)
  await disabled.check()
  expect(disabled.phase()).toBe("unconfigured")
})

test("Kit prompts gate the download and restart choices and hide failure details", async () => {
  const app = await open("./BambooDesktopFixture.tsx", { platform: "macos", width: 800, height: 720 })
  await app.press("id:translated")
  await app.waitFor("text:App updates")
  await app.press("id:check-update")
  await app.waitFor("id:download-update")
  await app.press("id:download-update")
  await app.waitFor("text:Signed notes")
  await app.press("id:cancel")
  await app.waitFor("text:empty")
  await app.press("id:download-update")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("id:restart-update")
  await app.waitFor("text:download")
  await app.press("id:restart-update")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:download stop restart released")
  expect(app.texts().join("").includes("internal details")).toBe(false)
  expect(app.enabled("id:quit-update")).toBe(true)
  await app.press("id:quit-update")
  await app.waitFor("id:confirm")
  await app.press("id:confirm")
  await app.waitFor("text:download stop restart released stop stage quit")
})
test("the browser dialog exposes only the origin, delegates each action and validates the current tab", async () => {
  const app = await open("./BambooDesktopFixture.tsx", { platform: "macos", width: 800, height: 760 })
  await app.press("id:translated")
  await app.press("id:browser-tools")
  await app.waitFor("text:Reader")
  await app.waitFor("text:https://example.test")
  expect(app.texts().join("").includes("secret=")).toBe(false)
  await app.press("id:browser-import-cookies")
  await app.waitFor("text:Cookies imported: 4. Reload the page.")
  await app.press("id:browser-extension-install")
  await app.waitFor("text:Restart Bamboo to apply the changes.")
  await app.press("id:browser-extension-remove-" + "ab".repeat(32))
  await app.waitFor("text:No extensions loaded")
  await app.press("id:browser-tools-close")
  await app.waitFor("text:en-US-list en-US-import en-US-install en-US-remove")
  await app.press("id:stale")
  await app.press("id:browser-tools")
  await app.waitFor("text:The page changed. Open browser tools again.")
  await app.press("id:browser-tools-close")
  await app.waitFor("text:en-US-list en-US-import en-US-install en-US-remove")
})

test("pressing the main close button keeps the host alive until it has drained", async () => {
  const app = await open("./BambooDesktopFixture.tsx", { platform: "macos", width: 800, height: 720 })
  const [id] = app.windowIds()
  await app.window(id!).pressClose()
  await app.waitFor("text:closing")
  expect(app.windowIds()).toEqual([id])
})
