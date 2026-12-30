import { expect, open, test } from "nsh/test"
import { handoffController } from "./HandoffController"
import { HandoffError, profileProtocol, requiredBytes, serveArgs, type Direction, type Invoke } from "./ProfileHandoff"

const profileId = "b".repeat(32)
const token = "a".repeat(64)
const empty = { v: 1, state: "empty" }
const imported = { v: 1, state: "imported", profileId }
const returned = { v: 1, state: "returned", profileId }
const plan = (direction: Direction = "import") => ({
  v: 1, state: "preview", direction, version: "2026.12.40", sessions: 1, projects: 3, attachments: 8,
  bytes: 42, componentBytes: direction === "import" ? 0 : 1024, excludedSessions: 0, excludedProjects: 0, excludedAttachments: 0, token,
})
const reply = (data: object, code = 0) => ({ code, lines: [JSON.stringify(data)] })

function setup(invoke: Invoke, preflight: Invoke = async () => clearReturn()) {
  const events: string[] = []
  let stopping = true
  const protocol = profileProtocol(async (args) => {
    events.push(args.join(" "))
    return args[1] === "check-return" ? preflight(args) : invoke(args)
  })
  const flow = handoffController(protocol, {
    launch: () => events.push("launch"),
    stop: async () => {
      events.push("stop")
      return stopping
    },
    release: () => events.push("release"),
  })
  return { events, flow, setStop: (ok: boolean) => { stopping = ok } }
}

test("an absent or returned identity never permits a serve command", () => {
  for (const value of [undefined, { state: "returned" as const, profileId }]) {
    let rejected = false
    try {
      serveArgs(value)
    } catch (error) {
      rejected = error instanceof HandoffError
    }
    expect(rejected).toBe(true)
  }
})

test("only the old host's empty usage reply permits a user-selected legacy launch", async () => {
  const { flow, events } = setup(async () => ({ code: 64, lines: [] }))
  await flow.startup()
  expect(flow.page()).toBe("legacy")
  expect(events).toEqual(["handoff status"])
  await flow.useLocal()
  expect(events).toEqual(["handoff status", "handoff status", "launch"])
  expect(serveArgs(flow.profile())).toEqual(["serve"])
  expect(await flow.bind()).toBe(undefined)
})

test("a malformed status or lock failure never falls back to serving or exposes diagnostics", async () => {
  for (const result of [
    { code: 0, lines: [] }, { code: null, lines: [] },
    { code: 0, lines: ["private"] }, { code: 64, lines: ["private"] },
    { code: 0, lines: [JSON.stringify(empty), JSON.stringify(empty)] },
    reply({ ...empty, private: "secret" }), reply({ ...empty, v: 2 }),
    reply({ ...imported, profileId: profileId.toUpperCase() }), reply({ state: "local", v: 1 }),
    reply({ v: 1, error: "busy" }, 75), reply({ v: 1, error: "version" }, 65),
  ]) {
    const { events, flow } = setup(async () => result)
    await flow.startup()
    await flow.useLocal()
    expect(flow.page()).toBe("error")
    expect(events).toEqual(["handoff status"])
    expect(flow.problem().includes("private")).toBe(false)
  }
})

test("empty profiles need an explicit choice and must bind to a new local identity after serve", async () => {
  let current = empty
  const { events, flow } = setup(async () => reply(current))
  await flow.startup()
  expect(flow.page()).toBe("choose")
  await flow.useLocal()
  flow.chooseNew()
  flow.cancel()
  expect(events).toEqual(["handoff status"])
  flow.chooseNew()
  await flow.useLocal()
  expect(serveArgs(flow.profile())).toEqual(["serve", "new"])
  current = { ...imported, state: "local" } as typeof imported
  expect(await flow.bind()).toBe(profileId)
  expect(serveArgs(flow.profile())).toEqual(["serve", profileId])
  current = { ...imported, state: "local", profileId: "e".repeat(32) } as typeof imported
  expect(await flow.bind().then(() => false, () => true)).toBe(true)
})

test("profile inspection checks direction, counts, version and proof before offering any operation", async () => {
  for (const invalid of [
    { ...plan(), version: "trunk" }, { ...plan(), direction: "return" }, { ...plan(), token: "a".repeat(63) },
    { ...plan(), sessions: 0.5 }, { ...plan(), attachments: -1 }, { ...plan(), bytes: 2 ** 54 },
    { ...plan(), componentBytes: 42 }, { ...plan(), componentBytes: undefined },
    { ...plan(), bytes: Number.MAX_SAFE_INTEGER },
    { ...plan(), excludedAttachments: undefined }, { ...plan(), path: "/not-allowed" },
  ]) {
    const { flow, events } = setup(async (args) => reply(args[1] === "status" ? empty : invalid))
    await flow.startup()
    await flow.inspect()
    expect(flow.page()).toBe("error")
    flow.saved.set(true)
    flow.accepted.set(true)
    await flow.confirm()
    expect(events).toEqual(["handoff status", "handoff status", "handoff inspect"])
  }
})

test("side chat counts must form a complete, bounded summary of the selected trees", async () => {
  const row = { sideChats: 1, excludedSideChats: 0 }
  for (const extra of [
    { sideChats: 1 }, { excludedSideChats: 1 }, { ...row, sideChats: 0 }, { ...row, sideChats: null },
    { ...row, sideChats: 2, excludedSessions: 2 }, { ...row, excludedSideChats: 1 },
    { ...row, excludedSideChats: -1 }, { ...row, excludedSideChats: 0.25 },
    { ...row, sideChats: true }, { ...row, other: 1 }, { ...row, excludedSideChats: Number.MAX_SAFE_INTEGER },
  ]) {
    const host = profileProtocol(async () => reply({ ...plan(), ...extra }))
    expect(await host.inspect("import").then(() => false, (error) => error.reason === "invalid")).toBe(true)
  }
})

for (const direction of ["import", "return"] as const) {
  test("only a side chat is omitted, so explicit partial confirmation is required for " + direction, async () => {
    const calls: string[][] = []
    const host = profileProtocol(async args => {
      calls.push(args)
      if (args[1].startsWith("inspect")) return reply({ ...plan(direction), sideChats: 0, excludedSideChats: 1 })
      return reply(direction === "import" ? imported : returned)
    })
    const preview = await host.inspect(direction)
    expect(await host.commit(preview, true, false).then(() => false, e => e.reason === "invalid")).toBe(true)
    expect(calls.length).toBe(1)
    await host.commit(preview, true, true)
    expect(calls[1]).toEqual(["handoff", direction, token, "drafts-saved", "accept-partial"])
  })

  test("a copied side chat is already included in the history byte count for " + direction, async () => {
    const calls: string[][] = []
    const host = profileProtocol(async args => {
      calls.push(args)
      if (args[1].startsWith("inspect")) return reply({ ...plan(direction), sideChats: 1, excludedSideChats: 0 })
      return reply(direction === "import" ? imported : returned)
    })
    const preview = await host.inspect(direction)
    expect(requiredBytes(preview)).toBe(direction === "import" ? 84 : 1108)
    await host.commit(preview, true, false)
    expect(calls[1]).toEqual(["handoff", direction, token, "drafts-saved"])
  })
}

test("return requires a compatible component plan and counts the snapshot and cache separately", async () => {
  for (const componentBytes of [0, -1, 0.5, undefined, Number.MAX_SAFE_INTEGER]) {
    const protocol = profileProtocol(async () => reply({ ...plan("return"), componentBytes }))
    expect(await protocol.inspect("return").then(() => false, (error) => error.reason === "invalid")).toBe(true)
  }
  const protocol = profileProtocol(async () => reply(plan("return")))
  expect(requiredBytes(await protocol.inspect("return"))).toBe(1108)
})

test("only a fresh, separately approved partial plan can be committed and a double press never repeats it", async () => {
  let state = empty
  const { flow, events } = setup(async (args) => {
    if (args[1] === "inspect") return reply({ ...plan(), excludedProjects: 2 })
    if (args[1] === "import") state = imported
    return reply(state)
  })
  await flow.startup()
  await flow.inspect()
  flow.saved.set(true)
  await flow.confirm()
  expect(flow.page()).toBe("review")
  flow.accepted.set(true)
  flow.cancel()
  await flow.inspect()
  expect(flow.saved()).toBe(false)
  expect(flow.accepted()).toBe(false)
  flow.saved.set(true)
  flow.accepted.set(true)
  await Promise.all([flow.confirm(), flow.confirm()])
  expect(events.filter((s) => s.startsWith("handoff import"))).toEqual([
    "handoff import " + token + " drafts-saved accept-partial",
  ])
  expect(events.at(-1)).toBe("launch")
  expect(await flow.bind()).toBe(profileId)
})

const clearReturn = () => reply({ v: 1, state: "idle", profileId })
const check = "handoff check-return " + profileId

test("running side chat keeps the writer online until the next explicit return review", async () => {
  let busy = true
  const { flow, events } = setup(async args =>
    reply(args[1] === "inspect-return" ? plan("return") : imported),
    async () => busy ? reply({ v: 1, error: "busy" }, 75) : clearReturn(),
  )
  await flow.startup()
  const review = async () => { events.push("review"); return true }
  flow.requestReturn(() => true, review)
  await flow.inspect()
  expect(events).toEqual(["handoff status", "launch", "review", check])
  expect(flow.page()).toBe("error")
  expect(flow.problem()).toBe("sideActive")
  expect(flow.stopped()).toBe(false)
  busy = false
  flow.retry()
  expect(flow.page()).toBe(null)
  await flow.inspect()
  expect(events.length).toBe(4)
  flow.requestReturn(() => true, review)
  await flow.inspect()
  expect(events.slice(4)).toEqual(["review", check, "stop", "handoff status", "handoff inspect-return"])
  expect(flow.page()).toBe("review")
})

test("running side chat check fails closed for an old host, a replaced profile or an invalid receipt", async () => {
  for (const result of [
    reply({ ...imported, state: "idle", profileId: "c".repeat(32) }),
    reply({ ...imported, state: "idle", extra: true }),
    reply({ ...imported, state: "idle", v: 2 }), reply(imported), reply({ v: 1, error: "pending" }, 65),
    reply({ v: 1, error: "unsafe" }, 65), reply({ v: 1, error: "unsupported" }, 65),
    { code: 64, lines: [] }, { code: null, lines: [] }, { code: 0, lines: ["{}"] },
  ]) {
    const { flow, events } = setup(async () => reply(imported), async () => result)
    await flow.startup()
    flow.requestReturn(() => true)
    await flow.inspect()
    expect(flow.page()).toBe("error")
    expect(events).toEqual(["handoff status", "launch", check])
    expect(flow.stopped()).toBe(false)
  }
})

for (const change of ["draft", "disposed"]) {
  test("running side chat check cannot authorize a stale stop after " + change, async () => {
    let idle = true
    const { flow, events } = setup(async () => reply(imported), async () => {
      if (change === "draft") idle = false
      else flow.dispose()
      return clearReturn()
    })
    await flow.startup()
    flow.requestReturn(() => idle)
    await flow.inspect()
    expect(events).toEqual(["handoff status", "launch", check])
    expect(flow.stopped()).toBe(false)
  })
}

test("pending work and host shutdown failure block switch-back before reading the source", async () => {
  const { flow, events, setStop } = setup(async () => reply(imported))
  await flow.startup()
  let idle = false
  flow.requestReturn(() => idle)
  expect(flow.page()).toBe(null)
  idle = true
  flow.requestReturn(() => idle)
  idle = false
  await flow.inspect()
  expect(flow.problem()).toBe("busy")
  flow.retry()
  setStop(false)
  flow.requestReturn(() => true)
  await flow.inspect()
  expect(flow.problem()).toBe("shutdown")
  expect(events).toEqual(["handoff status", "launch", check, "stop", "release"])
})

test("a return error cannot resume a writer and a lost receipt is checked without publishing twice", async () => {
  let version = imported
  let busy = true
  const { flow, events } = setup(async (args) => {
    if (args[1] === "inspect-return") {
      if (busy) return reply({ v: 1, error: "busy" }, 75)
      return reply(plan("return"))
    }
    if (args[1] === "return") {
      version = returned
      throw new HandoffError("io")
    }
    return reply(version)
  })
  await flow.startup()
  flow.requestReturn(() => true)
  await flow.inspect()
  expect(flow.page()).toBe("error")
  busy = false
  await flow.inspect()
  expect(flow.page()).toBe("review")
  flow.saved.set(true)
  await flow.confirm()
  expect(flow.page()).toBe("error")
  await flow.inspect()
  expect(flow.page()).toBe("returned")
  await flow.startup()
  expect(events.filter((s) => s === "launch" || s === "stop" || s.startsWith("handoff return"))).toEqual([
    "launch", "stop", "handoff return " + token + " drafts-saved",
  ])
  expect(events.includes("release")).toBe(false)
})

test("abandoning return review requires an explicit restart of the same verified profile", async () => {
  const { flow, events } = setup(async (args) => reply(args[1] === "inspect-return" ? plan("return") : imported))
  await flow.startup()
  flow.requestReturn(() => true)
  await flow.inspect()
  flow.cancel()
  expect(flow.page()).toBe("resume")
  expect(events.includes("release")).toBe(false)
  await flow.useLocal()
  expect(events.slice(-3)).toEqual(["handoff status", "release", "launch"])
})

test("late inspections after disposal and mismatched identities cannot launch or commit", async () => {
  const a = setup(async () => {
    a.flow.dispose()
    return reply(imported)
  })
  await a.flow.startup()
  expect(a.events).toEqual(["handoff status"])
  let status = empty
  const b = setup(async (args) => reply(args[1] === "inspect" ? plan() : status))
  await b.flow.startup()
  await b.flow.inspect()
  status = imported
  b.flow.saved.set(true)
  await b.flow.confirm()
  expect(b.flow.problem()).toBe("conflict")
  expect(b.events.some((s) => s.startsWith("handoff import"))).toBe(false)
})

for (const [locale, label] of [
  ["zh-CN", "侧聊"], ["en-US", "Side chats"], ["zh-TW", "側聊"],
  ["ja-JP", "サイドチャット"], ["fr-FR", "Discussions parallèles"], ["hi-IN", "साइड चैट"],
]) {
  test("a narrow preview lists kept and omitted side chats separately in " + locale, async () => {
    const app = await open("./HandoffFixture.tsx", {
      platform: "macos", width: 360, height: 720,
      storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    })
    await app.waitFor("id:transfer-inspect")
    await app.press("id:transfer-inspect")
    await app.waitFor("id:transfer-side-excluded")
    expect(app.texts().includes(label + " 6")).toBe(true)
    expect(app.texts().includes(label + " 2")).toBe(true)
    expect(app.enabled("id:transfer-commit")).toBe(false)
  })
}

test("the native welcome flow makes omissions visible and returns to the copy without a second launch", async () => {
  const app = await open("./HandoffFixture.tsx", { platform: "macos", width: 900, height: 864 })
  await app.waitFor("id:transfer-new")
  await app.press("id:transfer-new")
  await app.press("id:transfer-cancel")
  await app.press("id:transfer-inspect")
  await app.waitFor("id:transfer-excluded")
  expect(app.shows("id:transfer-side-chats")).toBe(true)
  expect(app.shows("id:transfer-side-excluded")).toBe(true)
  expect(app.texts().join("").includes("24.1 KiB")).toBe(true)
  expect(app.count("id:transfer-components")).toBe(0)
  expect(app.enabled("id:transfer-commit")).toBe(false)
  await app.press("id:transfer-saved")
  expect(app.enabled("id:transfer-commit")).toBe(false)
  await app.press("id:transfer-partial")
  expect(app.enabled("id:transfer-commit")).toBe(true)
  expect(app.texts().join("").includes("a".repeat(64))).toBe(false)
  await app.press("id:transfer-commit")
  await app.waitFor("text:serve-1")
  await app.press("id:start-return")
  await app.press("id:transfer-stop")
  await app.waitFor("id:transfer-saved")
  expect(app.count("id:transfer-partial")).toBe(0)
  await app.waitFor("id:transfer-components")
  expect(app.shows("id:transfer-side-chats")).toBe(true)
  expect(app.shows("id:transfer-side-excluded")).toBe(false)
  expect(app.texts().join("").includes("658.0 MiB")).toBe(true)
  expect(app.enabled("id:transfer-commit")).toBe(false)
  await app.press("id:transfer-saved")
  await app.press("id:transfer-commit")
  await app.waitFor("id:transfer-command")
  expect(app.texts().join("").includes("BodhiReturn")).toBe(true)
  expect(app.count("text:serve-2")).toBe(0)
})
