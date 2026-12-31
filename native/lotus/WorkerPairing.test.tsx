import { expect, open, test, type App, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19321/api/v1/"
const endpoint = api + "bamboo/settings/pairing"
const fabric = api + "bamboo/config/sections/cluster-fabric"
const address = "192.168.1.20"
const link = "bamboo://join/" + address + ":45123#" + "c".repeat(64)
const fingerprint = "0123456789abcdef"
const member = { id: "id1", label: "Work Mac", mode: "default" }
const existing = { ...member, id: "kept", label: "Previous", online: true }
const admitted = { ...member, online: true }
const host = { address, cluster: "local", members: [] as object[], roles: ["worker"] }
const idle = { revision: "initial", addresses: [address] }
const invitation = () => ({
  link, fingerprint, advertised: false, pending: [] as object[], expires_at: new Date(Date.now() + 240000).toISOString(),
})
const service = (version = "0.0.0") => ({ body: {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo", version },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
} })
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
const sent = (app: App) => app.requests().filter(r => r.method !== "GET")
const post = (action: string) => "POST " + endpoint + "/" + action
const button = "id:pair-open"
async function clusters(routes: Routes, locale = "zh-CN", width = 930) {
  const app = await open("./RuntimeFixture.tsx", {
    platform: "macos", width, height: 850, clipboard: "untouched",
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: {
      [fabric]: { body: { revision: 1, data: { nodes: [] } } },
      [api + "bootstrap"]: service(), [endpoint]: { body: idle }, ...routes,
    },
  })
  await app.press("id:clusters")
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  const addNode = "id:runtime-node-add"
  await app.waitUntil(() => app.shows(addNode) && app.enabled(addNode))
  return app
}
async function panel(routes: Routes = {}, locale?: string, width?: number) {
  const a = await clusters(routes, locale, width)
  await a.waitFor(button)
  await a.press(button)
  await a.waitFor("id:pair-close")
  return a
}

test("a supported local owner opens Worker pairing without sending a decision", async () => {
  const a = await panel()
  await a.waitFor("id:pair-invite")
  expect(a.enabled("id:pair-join")).toBe(true)
  expect(sent(a)).toEqual([])
  await a.keyboard.press("escape")
  await a.waitUntil(() => !a.shows("id:pair-close"))
  expect(a.enabled("id:runtime-node-add")).toBe(true)
})

const payloads = (a: App) => sent(a).map(r => [r.url.slice(endpoint.length + 1), JSON.parse(r.body!)])
const readCount = (a: App) => a.requests().filter(r => r.url === endpoint).length

for (const initial of [404, 503, "older Host"] as const) {
  test("panel refresh can restore pairing after " + initial + " without leaving the list", async () => {
    let restored = false
    const a = await clusters({
      [api + "bootstrap"]: () => service(!restored && initial === "older Host" ? "2026.12.41" : "0.0.0"),
      [endpoint]: () => restored || initial === "older Host" ? { body: idle } : { status: initial },
    })
    if (initial !== "older Host") await a.waitUntil(() => readCount(a) > 0)
    expect(readCount(a)).toBe(initial === "older Host" ? 0 : 1)
    expect(a.shows(button)).toBe(false)
    restored = true
    await a.press("id:runtime-refresh")
    await a.waitFor(button)
    await a.waitUntil(() => a.enabled(button))
    expect(readCount(a)).toBe(initial === "older Host" ? 1 : 2)
    expect(sent(a)).toEqual([])
  })
}

test("panel refresh withdraws unavailable pairing and ignores an older probe", async () => {
  let reads = 0, returned = false
  let release!: () => void
  const delayed = new Promise<void>(resolve => { release = resolve })
  const a = await clusters({
    [endpoint]: async () => {
      if (++reads === 1) return { body: idle }
      if (reads !== 2) return { status: 404 }
      await delayed
      returned = true
      return { body: idle }
    },
  })
  try {
    await a.waitFor(button)
    await a.press("id:runtime-refresh")
    await a.waitUntil(() => reads === 2 && a.enabled("id:runtime-refresh"))
    await a.press("id:runtime-refresh")
    await a.waitUntil(() => !a.shows(button) && a.enabled("id:runtime-node-add"))
  } finally {
    release()
  }
  await a.waitUntil(() => returned)
  expect(a.shows(button)).toBe(false)
  expect(readCount(a)).toBe(3)
  expect(sent(a)).toEqual([])
})

const click = async (a: App, id: string) => {
  await a.waitUntil(() => a.enabled("id:pair-" + id))
  await a.press("id:pair-" + id)
}
function privateView(a: App) {
  const values = JSON.stringify([a.texts(), a.storage(), a.openedUrls()])
  expect(values.includes(link)).toBe(false)
  expect(values.includes("never-display")).toBe(false)
}

for (const [name, routes] of [
  ["older server", { [api + "bootstrap"]: service("2026.12.41") }],
  ["denied owner", { [api + "bootstrap"]: { status: 403 } }],
  ["unavailable", { [endpoint]: { status: 404 } }],
  ["malformed", { [endpoint]: { body: { ...idle, host: { ...host, members: [{ ...member, label: "never-display!" }] } } } }],
  ["duplicate pending", { [endpoint]: { body: { ...idle, host, invitation: { ...invitation(), pending: [member, member] } } } }],
] as const) {
  test("pairing hidden for " + name + " and SSH kept available", async () => {
    const a = await clusters(routes)
    await a.wait(130)
    expect(a.shows(button)).toBe(false)
    if (routes[api + "bootstrap"]) expect(readCount(a)).toBe(0)
    expect(a.enabled("id:runtime-node-add")).toBe(true)
    expect(sent(a)).toEqual([])
    privateView(a)
  })
}

test("private invitation needs a name, stays unadvertised and only copies after confirmation", async () => {
  let active: object = idle
  const a = await panel({
    [endpoint]: () => ({ body: active }),
    [post("invite")]: () => ({ body: active = { ...idle, revision: "invited", host, invitation: invitation() } }),
    [post("cancel")]: () => ({ body: active = { ...idle, revision: "cancelled", host } }),
    [post("stop")]: () => ({ body: active = { ...idle, revision: "stopped" } }),
  })
  await click(a, "invite")
  expect(a.enabled("id:pair-create")).toBe(false)
  await a.type("id:pair-cluster", "bad!")
  expect(a.enabled("id:pair-create")).toBe(false)
  await a.clear("id:pair-cluster")
  await a.type("id:pair-cluster", "local")
  await click(a, "create")
  await a.waitFor("id:pair-copy")
  expect(a.clipboard()).toBe("untouched")
  expect(a.texts().join("").includes(fingerprint)).toBe(false)
  privateView(a)
  await click(a, "copy")
  await a.waitUntil(() => a.clipboard() === link)
  await click(a, "cancel")
  await a.waitFor("id:pair-invite")
  await click(a, "stop")
  await a.waitFor("id:pair-stop-cancel")
  expect(sent(a).length).toBe(2)
  await click(a, "stop")
  await a.waitUntil(() => !a.shows("id:pair-stop"))
  expect(payloads(a)).toEqual([
    ["invite", { address, cluster: "local", advertise: false, expected_revision: "initial" }],
    ["cancel", { expected_revision: "invited" }], ["stop", { expected_revision: "cancelled" }],
  ])
  privateView(a)
})

test("a six-digit approval is tied to the reviewed identity and survives ordinary refresh", async () => {
  const offer = { ...invitation(), advertised: true, pending: [member] }
  let active: object = { ...idle, host: { ...host, members: [existing] }, invitation: offer }
  const a = await panel({
    [endpoint]: () => ({ body: active }),
    [post("approve")]: () => ({ body: active = { ...idle, revision: "approved",
      host: { ...host, members: [admitted, { ...existing, online: false }] } } }),
    [post("revoke")]: () => ({ body: active = { ...idle, revision: "revoked", host: { ...host, members: [existing] } } }),
  })
  const input = "id:pair-code-id1"
  await a.waitFor(input)
  expect(a.texts().join("").includes(fingerprint)).toBe(true)
  await a.type(input, "0012")
  expect(a.enabled("id:pair-approve-id1")).toBe(false)
  const reads = readCount(a)
  await click(a, "refresh")
  await a.waitUntil(() => readCount(a) > reads)
  expect(a.value(input)).toBe("0012")
  await a.type(input, "34")
  await click(a, "approve-id1")
  await a.waitFor("id:pair-revoke-id1")
  expect(a.shows(input)).toBe(false)
  await click(a, "revoke-id1")
  await click(a, "revoke-id1-cancel")
  expect(sent(a).length).toBe(1)
  await click(a, "revoke-id1")
  await click(a, "revoke-id1")
  await a.waitUntil(() => !a.shows("id:pair-revoke-id1"))
  expect(payloads(a)).toEqual([
    ["approve", { id: "id1", code: "001234", expected_revision: "initial" }],
    ["revoke", { id: "id1", expected_revision: "approved" }],
  ])
})

test("expired invitations cannot be copied or approved", async () => {
  const a = await panel({ [endpoint]: { body: { ...idle, host,
    invitation: { ...invitation(), expires_at: "2020-01-01T12:00:00Z", pending: [member] },
  } } })
  await a.waitFor("id:pair-expired")
  expect(a.shows("id:pair-copy")).toBe(false)
  expect(a.shows("id:pair-code-id1")).toBe(false)
  expect(a.clipboard()).toBe("untouched")
  expect(sent(a)).toEqual([])
})

async function fill(a: App) {
  await a.type("id:pair-device", "Work Mac")
  await a.type("id:pair-workspace", "/shared/checkout")
}

test("manual worker joins require explicit review, preserve the private link and leave once", async () => {
  let current: object = idle
  const a = await panel({
    [endpoint]: () => ({ body: current }),
    [post("join")]: () => ({ body: current = { ...idle, revision: "joined",
      worker: { phase: "confirm", mode: "default", code: "001122", model: "never-display" } } }),
    [post("leave")]: () => ({ body: current = { ...idle, revision: "left" } }),
  })
  await click(a, "join")
  await fill(a)
  expect(a.enabled("id:pair-request")).toBe(false)
  await a.type("id:pair-link", "bad")
  expect(a.enabled("id:pair-request")).toBe(false)
  await a.clear("id:pair-link")
  await a.type("id:pair-link", link)
  await click(a, "request")
  await a.waitFor("id:pair-review")
  expect(sent(a)).toEqual([])
  privateView(a)
  await click(a, "refresh")
  await click(a, "request")
  await a.waitFor("id:pair-worker-code")
  expect(a.texts().join("").includes("001122")).toBe(true)
  privateView(a)
  await click(a, "leave")
  await click(a, "leave")
  await a.waitFor("id:pair-join")
  expect(payloads(a)).toEqual([
    ["join", { link, label: member.label, mode: "default", workspace: "/shared/checkout", expected_revision: "initial" }],
    ["leave", { expected_revision: "joined" }],
  ])
  expect(a.clipboard()).toBe("untouched")
})

test("discovery is explicit and neither the offer nor a refresh supplies the trusted fingerprint", async () => {
  const publicLink = link.split("#")[0]
  const nearby = { link: publicLink, address, fingerprint }
  const a = await panel({
    [post("discover")]: { body: { hosts: [nearby, nearby, { ...nearby, link }, { ...nearby, address: "192.168.1.1" }] } },
    [post("join")]: { body: { ...idle, revision: "ok", worker: { phase: "joining", mode: "default" } } },
  })
  await click(a, "join")
  await fill(a)
  expect(sent(a)).toEqual([])
  await click(a, "discover")
  await a.waitFor("id:pair-host-0")
  expect(a.shows("id:pair-host-1")).toBe(false)
  expect(a.texts().join("").includes(fingerprint)).toBe(false)
  await click(a, "host-0")
  expect(a.enabled("id:pair-request")).toBe(false)
  expect(a.value("id:pair-fingerprint")).toBe("")
  await a.type("id:pair-fingerprint", "0123456789abcde")
  expect(a.enabled("id:pair-request")).toBe(false)
  await click(a, "refresh")
  await a.type("id:pair-fingerprint", "f")
  await click(a, "request")
  expect(payloads(a)).toEqual([["discover", {}]])
  await click(a, "request")
  await a.waitFor("id:pair-leave")
  expect(payloads(a)).toEqual([
    ["discover", {}],
    ["join", { link: publicLink, fingerprint, label: member.label, mode: "default",
      workspace: "/shared/checkout", expected_revision: "initial" }],
  ])
})

test("bypass requires separate consent that edits invalidate before a worker can join", async () => {
  const a = await panel({
    [post("join")]: { body: { ...idle, revision: "ok", worker: { phase: "connecting", mode: "bypassPermissions" } } },
  })
  await click(a, "join")
  await fill(a)
  await a.type("id:pair-link", link)
  await click(a, "mode")
  await a.waitFor("text:绕过权限")
  await a.press("text:绕过权限")
  await a.waitFor("id:pair-bypass")
  expect(a.enabled("id:pair-request")).toBe(false)
  await click(a, "bypass")
  await click(a, "request")
  expect(sent(a)).toEqual([])
  await a.type("id:pair-device", " 2")
  expect(a.enabled("id:pair-request")).toBe(false)
  expect(a.shows("id:pair-review")).toBe(false)
  await click(a, "bypass")
  await click(a, "request")
  await click(a, "request")
  await a.waitFor("id:pair-leave")
  expect(payloads(a)).toEqual([["join", {
    link, label: "Work Mac 2", mode: "bypassPermissions", allow_bypass: true,
    workspace: "/shared/checkout", expected_revision: "initial",
  }]])
})

test("an invitation cannot be approved after the remote request changed", async () => {
  const offer = { ...invitation(), pending: [member] }
  let switched = false
  const a = await panel({
    [endpoint]: () => ({ body: { ...idle, host,
      invitation: switched ? { ...offer, pending: [{ ...member, mode: "bypassPermissions" }] } : offer } }),
  })
  await a.waitFor("id:pair-code-id1")
  await a.type("id:pair-code-id1", "103456")
  switched = true
  await click(a, "approve-id1")
  await a.waitFor("id:pair-error")
  expect(sent(a)).toEqual([])
  expect(a.value("id:pair-code-id1")).toBe("")
})

for (const failed of ["conflict", "lost reply", "invalid receipt"]) {
  test("read back without repeating a decision after " + failed, async () => {
    const a = await panel({
      [post("invite")]: failed === "conflict" ? { status: 409 } :
        failed === "lost reply" ? { error: "never-display" } : { body: idle },
    })
    await click(a, "invite")
    await a.type("id:pair-cluster", "local")
    const reads = readCount(a)
    await click(a, "create")
    await a.waitFor("id:pair-error")
    await a.waitUntil(() => readCount(a) >= reads + 2 && a.enabled("id:pair-create"))
    expect(a.value("id:pair-cluster")).toBe("local")
    expect(sent(a).length).toBe(1)
    privateView(a)
  })
}

async function isolated(change: string, routes: Routes = {}, locale = "zh-CN") {
  return open("./WorkerPairingFixture.tsx", {
    platform: "macos", width: 392, height: 740,
    host: { params: { change } },
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: { [api + "bootstrap"]: service(), [endpoint]: { body: idle }, ...routes },
  })
}

for (const change of ["remote", "device"]) test("no pairing request on " + change, async () => {
  const a = await isolated(change)
  await a.wait(100)
  expect(a.shows(button)).toBe(false)
  expect(a.requests()).toEqual([])
})

for (const change of ["owner", "switch", "replace"]) {
  test("late invitation is discarded on " + change + " change", async () => {
    const next = api.replace("19321", "19322")
    const a = await isolated(change, {
      [next + "bootstrap"]: service(),
      [endpoint.replace("19321", "19322")]: { body: { ...idle, revision: "another" } },
      [post("invite")]: { delay: 850, body: { ...idle, revision: "stale", host, invitation: invitation() } },
    })
    await a.waitFor(button)
    await a.press(button)
    await click(a, "invite")
    await a.type("id:pair-cluster", "local")
    await click(a, "create")
    await a.waitFor("text:changed")
    await a.wait(720)
    expect(sent(a).length).toBe(1)
    expect(a.shows("id:pair-close")).toBe(false)
    expect(a.shows("id:pair-copy")).toBe(false)
    if (change === "owner") expect(a.shows(button)).toBe(false)
    else {
      await a.waitFor(button)
      await a.press(button)
      await click(a, "invite")
      expect(a.value("id:pair-cluster")).toBe("")
    }
    privateView(a)
  })
}

test("a failed pairing poll keeps form inputs and blocks decisions until the owner refreshes", async () => {
  let unavailable = false
  const active = { ...idle, host, invitation: { ...invitation(), pending: [member] } }
  const a = await panel({ [endpoint]: () => unavailable ? { status: 503 } : { body: active } })
  await a.waitFor("id:pair-code-id1")
  await a.type("id:pair-code-id1", "001234")
  await click(a, "join")
  await a.type("id:pair-link", link)
  await fill(a)
  await click(a, "request")
  await a.waitFor("id:pair-review")
  const retained = () => {
    expect(a.value("id:pair-device")).toBe(member.label)
    expect(a.value("id:pair-workspace")).toBe("/shared/checkout")
    expect(a.value("id:pair-code-id1")).toBe("001234")
    expect(a.shows("id:pair-review")).toBe(true)
    expect(sent(a)).toEqual([])
  }
  unavailable = true
  await a.waitFor("id:pair-error", { timeout: 5500 })
  retained()
  for (const id of ["copy", "cancel", "approve-id1", "stop", "request"]) {
    expect(a.enabled("id:pair-" + id)).toBe(false)
  }
  unavailable = false
  await click(a, "refresh")
  await a.waitUntil(() => a.enabled("id:pair-request") && a.enabled("id:pair-approve-id1"))
  expect(a.shows("id:pair-error")).toBe(false)
  retained()
})

for (const action of ["refresh", "copy", "cancel"]) {
  test("owner loss during pairing status read blocks " + action, async () => {
    let revoke = false, authorized = true
    const active = { ...idle, host, invitation: invitation() }
    const a = await panel({
      [api + "bootstrap"]: () => authorized ? service() : { status: 403 },
      [endpoint]: () => {
        if (!revoke) return { body: active }
        authorized = false
        const worker = { phase: "confirm", mode: "default", code: "001122" }
        return { delay: 100, body: action === "refresh" ? { ...idle, worker } : active }
      },
      [post("cancel")]: { status: 403 },
    })
    await a.waitFor("id:pair-copy")
    revoke = true
    await click(a, action)
    await a.waitUntil(() => !a.shows(button) || a.shows("id:pair-worker-code") ||
      a.clipboard() !== "untouched" || sent(a).length > 0)
    expect(authorized).toBe(false)
    expect(sent(a)).toEqual([])
    expect(a.clipboard() === "untouched").toBe(true)
    expect(a.shows("id:pair-worker-code")).toBe(false)
    expect(a.shows("id:pair-close")).toBe(false)
    expect(a.shows(button)).toBe(false)
    privateView(a)
  })
}

test("permission loss during editing discards the draft and blocks the pending command", async () => {
  let authorized = true
  const a = await panel({ [api + "bootstrap"]: () => authorized ? service() : { status: 403 } })
  await click(a, "invite")
  await a.type("id:pair-cluster", "local")
  authorized = false
  await click(a, "create")
  await a.waitUntil(() => !a.shows(button) && !a.shows("id:pair-cluster"))
  expect(sent(a)).toEqual([])
  expect(a.enabled("id:runtime-node-add")).toBe(true)
})

test("approval code cannot follow an expired or replaced invitation", async () => {
  const old = { ...invitation(), pending: [member] }
  let current = old
  const a = await panel({ [endpoint]: () => ({ body: { ...idle, host, invitation: current } }) })
  await a.waitFor("id:pair-code-id1")
  await a.type("id:pair-code-id1", "987654")
  current = { ...old, link: link.split("#")[0] + "#" + "d".repeat(64), fingerprint: "abcdabcdabcdabcd" }
  const reads = readCount(a)
  await click(a, "refresh")
  await a.waitUntil(() => readCount(a) > reads)
  await a.wait(100)
  expect(a.value("id:pair-code-id1")).toBe("")
  expect(sent(a)).toEqual([])
})

for (const [locale, title] of [
  ["zh-CN", "Swarm 配对"], ["en-US", "Swarm pairing"], ["zh-TW", "Swarm 配對"],
  ["ja-JP", "Swarm のペアリング"], ["fr-FR", "Jumelage Swarm"], ["hi-IN", "Swarm पेयरिंग"],
]) test("narrow pairing in " + locale + " shows a translated dialog and an explicit way back", async () => {
  const a = await isolated("idle", {}, locale)
  await a.waitFor(button)
  expect(a.texts().includes(title)).toBe(true)
  await a.press(button)
  await click(a, "join")
  await a.waitFor("id:pair-workspace")
  for (const id of ["pair-close", "pair-link", "pair-workspace", "pair-request", "pair-back"]) {
    const box = a.layout("id:" + id)!
    expect(box.x >= 0 && box.width > 0 && box.x + box.width <= 392).toBe(true)
  }
  await click(a, "back")
  await a.keyboard.press("escape")
  await a.waitUntil(() => !a.shows("id:pair-close"))
  expect(sent(a)).toEqual([])
})

test("expiry during review disables a still-visible invitation without waiting for another poll", async () => {
  let expiry = ""
  const a = await panel({
    [endpoint]: () => ({ body: { ...idle, host, invitation: {
      ...invitation(), pending: [member], expires_at: expiry || new Date(Date.now() + 30000).toISOString(),
    } } }),
  })
  await a.waitFor("id:pair-code-id1")
  expiry = new Date(Date.now() + 800).toISOString()
  await click(a, "refresh")
  await a.waitFor("id:pair-expired")
  expect(a.shows("id:pair-approve-id1")).toBe(false)
  expect(a.shows("id:pair-copy")).toBe(false)
  expect(sent(a)).toEqual([])
})

test("a stale confirmation is discarded before revocation and a changed version needs fresh review", async () => {
  const memberView = { ...host, members: [{ ...member, online: true }] }
  let revision = "first"
  const a = await panel({ [endpoint]: () => ({ body: { ...idle, host: memberView, revision } }) })
  await click(a, "revoke-id1")
  await a.waitFor("id:pair-revoke-id1-cancel")
  revision = "replacement"
  await click(a, "revoke-id1")
  await a.waitFor("id:pair-error")
  expect(sent(a)).toEqual([])
  expect(a.shows("id:pair-revoke-id1-cancel")).toBe(false)
})

for (const initial of ["single", "chosen", "unselected"]) {
  test("invitation keeps its draft and requires an explicit new address after " + initial, async () => {
    const other = "192.168.1.71"
    let addresses = initial === "single" ? [address] : [address, other]
    let offline = false
    const a = await panel({ [endpoint]: () => offline ? { status: 503 } : { body: { ...idle, addresses } } })
    await click(a, "invite")
    await a.type("id:pair-cluster", "LocalName")
    if (initial === "chosen") {
      await click(a, "address")
      await a.press("role:option[" + address + "]")
    }
    expect(a.enabled("id:pair-create")).toBe(initial !== "unselected")
    offline = true
    await click(a, "refresh")
    await a.waitFor("id:pair-error")
    expect(a.enabled("id:pair-create")).toBe(false)
    offline = false
    addresses = [other]
    await click(a, "refresh")
    await a.waitUntil(() => !a.shows("id:pair-error"))
    expect(a.enabled("id:pair-create")).toBe(false)
    expect(a.enabled("id:pair-address")).toBe(true)
    await click(a, "address")
    await a.press("role:option[" + other + "]")
    await a.waitUntil(() => a.enabled("id:pair-create"))
    expect(a.value("id:pair-cluster")).toBe("LocalName")
    expect(sent(a)).toEqual([])
  })
}

for (const initial of ["draft", "existing"]) {
  test("invitation keeps its original host intent across a refresh of " + initial, async () => {
    const other = "192.168.1.71"
    let changed = false
    const a = await panel({
      [endpoint]: () => ({ body: changed
        ? { revision: "new", addresses: [other], host: { ...host, address: other, cluster: "New" } }
        : initial === "existing" ? { ...idle, host } : idle }),
    })
    await click(a, "invite")
    if (initial === "draft") await a.type("id:pair-cluster", "Draft")
    await a.waitUntil(() => a.enabled("id:pair-create"))
    changed = true
    await click(a, "refresh")
    await a.waitFor("text:New · " + other)
    expect(a.enabled("id:pair-create")).toBe(false)
    if (initial === "draft") expect(a.value("id:pair-cluster")).toBe("Draft")
    await click(a, "back")
    await click(a, "invite")
    await a.waitUntil(() => a.enabled("id:pair-create"))
    expect(sent(a)).toEqual([])
  })
}

test("the Host must explicitly advertise, and an unavailable interface stops invitation creation", async () => {
  let addresses = [address]
  const a = await panel({
    [endpoint]: () => ({ body: { ...idle, addresses } }),
    [post("invite")]: { body: { ...idle, revision: "yes", host, invitation: { ...invitation(), advertised: true } } },
  })
  await click(a, "invite")
  await a.type("id:pair-cluster", "local")
  await click(a, "advertise")
  addresses = []
  await click(a, "create")
  await a.waitFor("id:pair-error")
  expect(sent(a)).toEqual([])
  expect(a.enabled("id:pair-create")).toBe(false)
  addresses = [address]
  await click(a, "refresh")
  await click(a, "create")
  await a.waitFor("id:pair-copy")
  expect(payloads(a)).toEqual([["invite", { address, cluster: "local", advertise: true, expected_revision: "initial" }]])
  expect(a.clipboard()).toBe("untouched")
  expect(a.texts().join("").includes(fingerprint)).toBe(true)
  privateView(a)
})

test("an unconfirmed join reply never replays and a later leave returns to an empty form", async () => {
  let active: object = idle
  const a = await panel({
    [endpoint]: () => ({ body: active }),
    [post("join")]: () => {
      active = { ...idle, revision: "lost", worker: { phase: "connected", mode: "default" } }
      return { error: "never-display" }
    },
    [post("leave")]: () => ({ body: active = { ...idle, revision: "left" } }),
  })
  await click(a, "join")
  await fill(a)
  await a.type("id:pair-link", link)
  await click(a, "request")
  await click(a, "request")
  await a.waitFor("id:pair-leave")
  expect(sent(a).length).toBe(1)
  expect(a.shows("id:pair-link")).toBe(false)
  await click(a, "leave")
  await click(a, "leave")
  await click(a, "join")
  expect(a.value("id:pair-link")).toBe("")
  expect(a.value("id:pair-workspace")).toBe("")
  privateView(a)
})

test("a busy pairing decision ignores Escape and backdrop, idle dismissal still works", async () => {
  let active: object = idle
  const a = await panel({
    [endpoint]: () => ({ body: active }),
    [post("invite")]: () => ({ delay: 1800, body: active = { ...idle, revision: "invited", host, invitation: invitation() } }),
  })
  const backdrop = () => a.press("id:pair-backdrop", { position: { x: 4, y: 4 } })
  await click(a, "invite")
  await a.type("id:pair-cluster", "local")
  await click(a, "create")
  await a.waitUntil(() => sent(a).length === 1)
  await a.keyboard.press("escape")
  expect(a.shows("id:pair-close")).toBe(true)
  await backdrop()
  expect(a.shows("id:pair-close")).toBe(true)
  await a.waitFor("id:pair-copy")
  await a.keyboard.press("escape")
  await a.waitUntil(() => !a.shows("id:pair-close"))
  await a.press(button)
  await a.waitFor("id:pair-copy")
  await backdrop()
  await a.waitUntil(() => !a.shows("id:pair-close"))
  expect(sent(a).length).toBe(1)
  privateView(a)
})

for (const [action, reason, after] of [
  ["approve", "changed member id", { members: [existing, { ...admitted, id: "wrong" }] }],
  ["approve", "changed label", { members: [existing, { ...admitted, label: "Changed" }] }],
  ["approve", "changed mode", { members: [existing, { ...admitted, mode: "plan" }] }],
  ["approve", "missing existing member", { members: [admitted] }],
  ["approve", "changed address", { address: "192.168.1.11", members: [existing, admitted] }],
  ["revoke", "changed cluster", { cluster: "other", members: [existing] }],
  ["revoke", "changed existing member", { members: [{ ...existing, mode: "plan" }] }],
  ["cancel", "changed address", { address: "192.168.1.11", members: [existing] }],
  ["cancel", "missing existing member", { members: [] }],
] as const) test("a mismatched pairing receipt is not accepted or repeated for " + action + " with " + reason, async () => {
  const before = action === "revoke"
    ? { ...idle, host: { ...host, members: [existing, admitted] } }
    : { ...idle, host: { ...host, members: [existing] }, invitation: { ...invitation(), pending: [member] } }
  const a = await panel({
    [endpoint]: { body: before },
    [post(action)]: { body: { ...idle, revision: "unrelated", host: { ...host, ...after } } },
  })
  await a.waitFor("id:pair-stop")
  const reads = readCount(a)
  if (action === "approve") {
    await a.type("id:pair-code-id1", "129874")
    await click(a, "approve-id1")
  } else if (action === "revoke") {
    await click(a, "revoke-id1")
    await click(a, "revoke-id1")
  } else await click(a, "cancel")
  await a.waitFor("id:pair-error")
  await a.waitUntil(() => readCount(a) >= reads + 2 && a.enabled("id:pair-revoke-kept"))
  expect(sent(a).length).toBe(1)
  privateView(a)
})

test("a successful pairing receipt arriving after owner access is lost stays private", async () => {
  let invited = false, rechecking = false
  let deny!: () => void
  const decision = new Promise<void>(resolve => { deny = resolve })
  const a = await panel({
    [api + "bootstrap"]: async () => {
      if (!invited) return service()
      rechecking = true
      await decision
      return { status: 403 }
    },
    [post("invite")]: () => {
      invited = true
      return { delay: 200, body: { ...idle, revision: "invited", host, invitation: invitation() } }
    },
  })
  await click(a, "invite")
  await a.type("id:pair-cluster", "local")
  await click(a, "create")
  // Hold the post-receipt owner check so premature disclosure is observable.
  try {
    await a.waitUntil(() => rechecking)
    expect(a.enabled("id:pair-close")).toBe(false)
    expect(a.value("id:pair-cluster")).toBe("local")
    expect(a.shows("id:pair-copy")).toBe(false)
    privateView(a)
  } finally {
    deny()
  }
  await a.waitFor("id:pair-close", { state: "gone" })
  await a.waitFor("id:runtime-node-add")
  expect(a.shows(button)).toBe(false)
  expect(a.shows("id:pair-cluster")).toBe(false)
  expect(a.shows("id:pair-copy")).toBe(false)
  expect(payloads(a)).toEqual([["invite", { address, cluster: "local", advertise: false, expected_revision: "initial" }]])
  expect(a.clipboard()).toBe("untouched")
  privateView(a)
})
