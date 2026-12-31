import { expect, open, test, type App, type OpenOptions } from "nsh/test"

const api = "http://127.0.0.1:19321/api/v1/"
const fabric = api + "bamboo/config/sections/cluster-fabric"
const decision = api + "bamboo/settings/placement-decision"
const nodes = api + "bamboo/settings/nodes/"
const echo = "POST " + nodes + "node-1/deploy?expected_revision=7&echo=true"
const bootstrap = api + "bootstrap"
const owner = { body: {
  schema_version: 1, api: { canonical_base_path: "/api/v1" }, server: { product: "bamboo", version: "2026.12.41" },
  auth: { policy: "open", password_enabled: false, device_auth_enabled: false, request_state: "local_bypass" },
} }
const observed_at = "2026-08-12T12:00:30.000000Z"
const last = {
  observed_at, role: "reviewer", pool: "build", candidates: 4, eligible: 0, dispatched: false,
  blockers: ["paused", "cluster_membership", "permission_mode", "missing_tools"], missing_tools: ["tools.read"],
  worker_label: "NeverReveal",
}
const report = { observed_at, pool_bindings: { reviewer: "build" }, last_decision: last }
const node = {
  id: "node-1", label: "Lab A", placement: { type: "local" }, enabled: true,
  trust_level: "trusted", deploy: { default_role: "build", auto_recover: false },
}
const running = { status: "running", worker_id: "worker-a", last_error: "NeverReveal" }
const inventory = (fields: object = {}, revision = 7) => ({
  revision, data: { nodes: [{ ...node, ...fields }], clusters: [{ name: "quality", node_ids: [node.id] }] },
})
const receipt = { id: node.id, state: running, revision: 8 }
const sent = (app: App) => app.requests().filter(r => r.method !== "GET")
const words = (a: App) => a.texts().join(" ")
const check = "id:runtime-echo-node-1"
const unknown = "无法确认操作结果，请先查看节点状态和日志。"
const verified = "已收到回声。测试 Worker 仍在运行，部署前请先停止它。"
type Routes = Exclude<NonNullable<OpenOptions["network"]>, string>
// Permission loss unmounts node controls. Refresh can finish before they return.
function waitForNodeAction(app: App, action: string) {
  const id = "id:runtime-" + action + "-node-1"
  return app.waitUntil(() => app.shows(id) && app.enabled(id))
}

async function panel(routes: Routes = {}, locale = "zh-CN", width = 930, clock?: OpenOptions["clock"]) {
  const app = await open("./RuntimeFixture.tsx", {
    platform: "macos", width, height: 930, clock,
    storage: { "lotus.preferences.v1": JSON.stringify({ locale }) },
    network: { [bootstrap]: owner, [fabric]: { body: inventory() }, [decision]: { body: report }, ...routes },
  })
  await app.press("id:clusters")
  expect(app.requests().length).toBe(0)
  await app.press("id:owner")
  const addNode = "id:runtime-node-add"
  await app.waitUntil(() => app.shows(addNode) && app.enabled(addNode))
  return app
}

test("pool diagnostics explain exclusions independently of node presence", async () => {
  const a = await panel()
  await a.waitFor("id:pool-eligible")
  for (const value of ["reviewer → build", "0/4", "Worker 已暂停", "不属于指定集群", "不允许该权限模式", "tools.read", "未确认"])
    expect(words(a).includes(value)).toBe(true)
  expect(words(a).includes("NeverReveal")).toBe(false)
  expect(sent(a)).toEqual([])
})

test("echo explicitly reviews a host and pool, then verifies one check before enabling stop", async () => {
  let committed = false
  const a = await panel({
    [fabric]: () => ({ body: committed ? inventory({ state: running }, 8) : inventory() }),
    [echo]: () => { committed = true; return { body: receipt, delay: 1550 } },
  })
  await a.press(check)
  await a.waitFor("text:开始检查")
  expect(words(a).includes("检查后进程会继续运行")).toBe(true)
  expect(words(a).includes("Lab A · node-1 · build")).toBe(true)
  await a.press("id:cancel")
  expect(sent(a)).toEqual([])
  await a.press(check)
  await a.press("id:confirm")
  await a.waitUntil(() => sent(a).length === 1)
  await a.keyboard.press("escape")
  expect(a.shows("id:confirm")).toBe(true)
  await a.press("id:dismiss", { position: { x: 4, y: 4 } })
  expect(a.shows("id:confirm")).toBe(true)
  await a.waitUntil(() => words(a).includes(verified))
  expect(words(a).includes("NeverReveal")).toBe(false)
  expect(a.shows(check)).toBe(false)
  expect(a.shows("id:runtime-deploy-node-1")).toBe(false)
  expect(a.enabled("id:runtime-stop-node-1")).toBe(true)
  expect(sent(a).map(r => [r.url, r.body])).toEqual([[echo.slice(5), "{}"]])
})

const delivered = { ...last, eligible: 1, dispatched: true, worker_label: "Worker B" }
const dispatched = { ...report, last_decision: delivered }
const changed = "节点设置已变更，请核对最新状态后再试。"

const pairing = api + "bamboo/settings/pairing"
const pairingOwner = { body: { ...owner.body, server: { product: "bamboo", version: "2026.12.42" } } }
const idlePairing = { body: { revision: "ready", addresses: [] } }
const poolReads = (a: App) => [fabric, decision, pairing].map(path => a.requests().filter(r => r.url === path).length)
const clocked = (routes: Routes = {}) => panel({
  [bootstrap]: pairingOwner, [pairing]: idlePairing, ...routes,
}, "zh-CN", 930, { time: Date.parse(observed_at) })

test("pool refresh updates inventory, scheduling and pairing together while visible", async () => {
  let active = false
  const a = await clocked({
    [fabric]: () => ({ body: active ? inventory({ state: running, label: "Worker B" }, 8) : inventory() }),
    [decision]: () => ({ body: active ? dispatched : report }),
    [pairing]: () => active ? { status: 404 } : idlePairing,
  })
  await a.waitUntil(() => a.shows("id:pair-open") && words(a).includes("0/4"))
  expect(poolReads(a)).toEqual([1, 1, 1])
  expect(a.enabled(check)).toBe(true)
  active = true
  await a.clock!.fastForward(30_001)
  await a.waitUntil(() => words(a).includes("已派发 · Worker B") && !a.shows("id:pair-open"))
  expect(poolReads(a)).toEqual([2, 2, 2])
  await waitForNodeAction(a, "stop")
  expect(a.shows(check)).toBe(false)
  await a.press("id:notifications")
  await a.waitUntil(() => !a.shows("id:pool-delivery"))
  await a.clock!.fastForward(60_001)
  expect(poolReads(a)).toEqual([2, 2, 2])
  expect(sent(a)).toEqual([])
})

for (const mode of ["editing", "reviewing", "logs", "pairing"]) {
  test("pool refresh waits while " + mode + " and resumes after dismissal", async () => {
    const a = await clocked()
    await a.waitUntil(() => a.shows("id:pair-open") && words(a).includes("0/4"))
    if (mode === "editing") {
      await a.press("id:runtime-edit-node-1")
      await a.clear(titleField)
      await a.type(titleField, "Retain this edit")
    } else if (mode === "pairing") {
      await a.press("id:pair-open")
      await a.waitFor("id:pair-invite")
      await a.press("id:pair-invite")
      await a.type("id:pair-cluster", "KeepMe")
    } else if (mode === "logs") {
      await a.press("id:node-logs-node-1")
      await a.waitFor("id:node-log-close")
    } else {
      await a.press(check)
      await a.waitFor("id:confirm")
    }
    const before = poolReads(a)
    await a.clock!.fastForward(30_001)
    expect(poolReads(a)).toEqual(before)
    if (mode === "editing") expect(a.value(titleField)).toBe("Retain this edit")
    if (mode === "pairing") expect(a.value("id:pair-cluster")).toBe("KeepMe")
    if (mode === "reviewing") expect(a.enabled("id:confirm")).toBe(true)
    await a.keyboard.press("escape")
    await a.waitUntil(() => !a.shows("id:confirm") && !a.shows("id:pair-close") && !a.shows("id:node-log-close"))
    await a.clock!.fastForward(30_001)
    await a.waitUntil(() => poolReads(a).every((count, i) => count > before[i]))
    expect(poolReads(a)).toEqual(before.map(n => n + 1))
    expect(sent(a)).toEqual([])
  })
}

test("pool refresh resumes once with fresh inventory when returning to the page", async () => {
  let active = false
  const a = await clocked({
    [fabric]: () => ({ body: active ? inventory({ state: running }, 8) : inventory() }),
    [decision]: () => ({ body: active ? dispatched : report }),
  })
  await a.waitUntil(() => a.shows("id:pair-open") && words(a).includes("0/4"))
  // Hidden AppKit test windows cannot always simulate a foreground transition.
  let simulate = true
  try {
    await a.setLifecycle("background")
  } catch (error) {
    if ((error as { code?: string }).code !== "ERR_NSH_TEST_UNSUPPORTED") throw error
    simulate = false
    await a.press("id:notifications")
  }
  active = true
  await a.clock!.fastForward(31_000)
  expect(poolReads(a)).toEqual([1, 1, 1])
  if (simulate) await a.setLifecycle("active")
  else await a.press("id:clusters")
  await a.waitUntil(() => words(a).includes("已派发 · Worker B") && poolReads(a)[2] >= 2)
  expect(poolReads(a)).toEqual([2, 2, 2])
  await waitForNodeAction(a, "stop")
  expect(sent(a)).toEqual([])
})

test("pool refresh cannot restore a blocked inventory before an explicit retry", async () => {
  let denied = false
  const a = await clocked({ [fabric]: () => denied ? { status: 403 } : { body: inventory() } })
  await a.waitUntil(() => a.shows("id:pair-open") && words(a).includes("0/4"))
  denied = true
  await a.clock!.fastForward(30_001)
  await a.waitFor("id:runtime-message")
  expectRetired(a)
  const before = poolReads(a)
  denied = false
  await a.clock!.fastForward(60_001)
  expect(poolReads(a)).toEqual(before)
  expectRetired(a)
  await a.press("id:runtime-refresh")
  await waitForNodeAction(a, "echo")
  await a.waitFor("id:pair-open")
  expect(sent(a)).toEqual([])
})

const inventoryEntries = ["runtime-node-add", "runtime-create", "runtime-edit-node-1", "runtime-delete-node-1",
  "runtime-echo-node-1", "node-logs-node-1", "runtime-edit-cluster:quality", "runtime-delete-cluster:quality"]
function expectRetired(a: App) {
  for (const id of inventoryEntries) expect(a.shows("id:" + id)).toBe(false)
  expect(words(a).includes("Lab A")).toBe(false)
  expect(words(a).includes("quality")).toBe(false)
  expect(a.shows("id:confirm")).toBe(false)
  expect(a.shows("id:pair-open")).toBe(false)
  expect(words(a).includes("Worker B")).toBe(false)
  expect(words(a).includes("reviewer → build")).toBe(false)
  expect(sent(a)).toEqual([])
}

for (const status of [401, 403]) {
  test("inventory access clears the whole previous view on " + status + " until an authorized refresh", async () => {
    let phase = "initial", delayed = 0
    const a = await panel({
      [bootstrap]: { body: { ...owner.body, server: { ...owner.body.server, version: "2026.12.42" } } },
      [api + "bamboo/settings/pairing"]: { body: { revision: "ready", addresses: [] } },
      [decision]: () => {
        if (phase !== "denied") return { body: report }
        delayed++
        return { body: dispatched, delay: 680 }
      },
      [fabric]: () => phase === "denied" ? { status, delay: 200 } : phase === "offline" ? { status: 503 }
        : { body: phase === "initial" ? inventory() : inventory({ label: "Lab C" }, 8) },
    })
    await a.waitFor("id:pair-open")
    await a.waitUntil(() => words(a).includes("reviewer → build"))
    phase = "denied"
    await a.press("id:runtime-refresh")
    await a.waitFor("id:runtime-message")
    expect(delayed).toBe(1)
    expectRetired(a)
    await a.wait(780)
    expectRetired(a)
    phase = "offline"
    await a.press("id:runtime-refresh")
    await a.waitUntil(() => a.enabled("id:runtime-refresh"))
    expectRetired(a)
    phase = "restored"
    await a.press("id:runtime-refresh")
    await a.waitFor("text:Lab C")
    await a.waitFor("id:pair-open")
    await a.waitUntil(() => words(a).includes("reviewer → build"))
    expect(a.enabled("id:runtime-edit-node-1")).toBe(true)
    expect(words(a).includes("Lab A")).toBe(false)
    expect(sent(a)).toEqual([])
  })
}

test("inventory access suspends edits on a transient failure until a fresh inventory", async () => {
  let offline = false
  const a = await panel({ [fabric]: () => offline ? { status: 503 } : { body: inventory() } })
  offline = true
  await a.press("id:runtime-refresh")
  await a.waitFor("id:runtime-message")
  expect(a.shows("text:Lab A")).toBe(true)
  for (const id of inventoryEntries) expect(a.enabled("id:" + id)).toBe(false)
  offline = false
  await a.press("id:runtime-refresh")
  await waitForNodeAction(a, "delete")
  expect(sent(a)).toEqual([])
})

const titleField = "id:catalog-field-label"
async function reviewLabel(a: App) {
  await a.press("id:runtime-edit-node-1")
  await a.clear(titleField)
  await a.type(titleField, "Retained edit")
  await a.press("id:confirm")
  await a.press("id:confirm")
  await a.waitUntil(() => a.shows("id:catalog-action-error") || !a.shows("id:confirm"))
}
function expectRetained(a: App) {
  expect(a.shows(titleField)).toBe(true)
  expect(a.value(titleField)).toBe("Retained edit")
  expect(a.shows("text:dirty")).toBe(true)
  expect(a.enabled("id:runtime-edit-node-1")).toBe(false)
  expect(sent(a)).toEqual([])
}

test("retained cluster edits require a successful fresh review and a separate confirmation after a 503", async () => {
  let reads = 0, saved = inventory()
  const a = await panel({
    [fabric]: () => ++reads === 2 ? { status: 503 } : { body: saved },
    ["PUT " + nodes + node.id]: r => {
      const body = JSON.parse(r.body!)
      saved = inventory({ label: body.label, deploy: body.deploy }, 8)
      return { body: { node_id: node.id, revision: 8 } }
    },
  })
  await reviewLabel(a)
  expectRetained(a)
  expect(reads).toBe(2)
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows(titleField))
  expect(reads).toBe(3)
  expect(sent(a)).toEqual([])
  expect(words(a).includes("Retained edit")).toBe(true)
  await a.press("id:confirm")
  await a.waitFor("text:更改已保存")
  expect(sent(a).length).toBe(1)
  expect(JSON.parse(sent(a)[0].body!).label).toBe("Retained edit")
  expect(a.shows("text:ready")).toBe(true)
})

for (const situation of ["denied", "replaced", "owner", "version", "cancel"]) {
  test("retained cluster edits are discarded on " + situation + " without applying a stale decision", async () => {
    let reads = 0, revoked = false
    const a = await panel({
      [bootstrap]: () => revoked ? { status: 403 } : situation === "version" && reads > 2
        ? { body: { ...owner.body, server: { ...owner.body.server, version: "2026.12.42" } } } : owner,
      [fabric]: () => ++reads === 1 ? { body: inventory() } : reads === 2 ? { status: 503 }
        : situation === "denied" ? { status: 401 }
        : situation === "cancel" ? { status: 503 }
        : { body: inventory({ label: situation === "replaced" ? "Replacement" : "Lab A" }) },
    })
    await reviewLabel(a)
    expectRetained(a)
    revoked = situation === "owner"
    await a.press("id:confirm")
    if (situation === "cancel") {
      await a.waitUntil(() => reads === 3 && a.enabled("id:confirm"))
      expectRetained(a)
      await a.press("id:cancel")
      expect(a.enabled("id:runtime-edit-node-1")).toBe(false)
    } else {
      await a.waitUntil(() => !a.shows("id:confirm"))
      expectRetired(a)
    }
    expect(a.shows("text:ready")).toBe(true)
    expect(a.shows(titleField)).toBe(false)
    expect(words(a).includes("Retained edit")).toBe(false)
    expect(sent(a)).toEqual([])
  })
}

test("retained cluster edits retire when the host version changes during an interrupted read", async () => {
  let reads = 0
  const a = await panel({
    [bootstrap]: () => reads > 1
      ? { body: { ...owner.body, server: { ...owner.body.server, version: "2026.12.42" } } } : owner,
    [fabric]: () => ++reads === 1 ? { body: inventory() } : { status: 503 },
  })
  await reviewLabel(a)
  expectRetired(a)
  expect(a.shows("text:ready")).toBe(true)
})

test("retained cluster edits still check the target after a successful second review", async () => {
  let reads = 0
  const a = await panel({
    [fabric]: () => ++reads === 2 ? { status: 503 } : { body: reads === 4 ? inventory({}, 8) : inventory() },
  })
  await reviewLabel(a)
  expectRetained(a)
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows(titleField))
  expect(sent(a)).toEqual([])
  await a.press("id:confirm")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(reads).toBe(4)
  expectRetired(a)
})

test("retained cluster logic never offers to retry a PUT with an unknown result", async () => {
  const a = await panel({ ["PUT " + nodes + node.id]: { status: 503 } })
  await reviewLabel(a)
  expect(a.shows(titleField) || a.shows("id:confirm")).toBe(false)
  expect(a.shows("id:runtime-message")).toBe(true)
  await a.press("id:runtime-refresh")
  await waitForNodeAction(a, "edit")
  expect(sent(a).map(r => r.method)).toEqual(["PUT"])
})

for (const action of ["edit", "delete", "echo"]) {
  test("inventory access lost while reviewing " + action + " retires the confirmation without writing", async () => {
    let allowed = true
    const a = await panel({
      [fabric]: () => allowed ? { body: inventory() } : { status: 403 },
      [decision]: { body: dispatched },
      ["DELETE " + nodes + node.id + "?expected_revision=7"]: { status: 403 },
      ["PUT " + nodes + node.id]: { status: 403 },
    })
    await a.waitUntil(() => words(a).includes("Worker B"))
    await waitForNodeAction(a, action)
    await a.press("id:runtime-" + action + "-node-1")
    if (action === "edit") {
      await a.type("id:catalog-field-label", " corrected")
      await a.press("id:confirm")
    }
    allowed = false
    await a.press("id:confirm")
    await a.waitFor("id:runtime-message")
    await a.waitUntil(() => a.enabled("id:runtime-refresh"))
    expect(sent(a)).toEqual([])
    expectRetired(a)
    allowed = true
    await a.press("id:runtime-refresh")
    await waitForNodeAction(a, "delete")
    expect(a.shows("id:confirm")).toBe(false)
    expect(sent(a)).toEqual([])
  })
}

for (const phase of ["preflight", "readback"]) {
  test("inventory access on a replacement service rejects a late " + phase + " for the previous owner", async () => {
    const delayed = phase === "preflight" ? 2 : 3
    let reads = 0
    const a = await open("./RuntimePoolFixture.tsx", {
      platform: "macos", width: 950, height: 950, host: { params: { change: "replace" } },
      network: {
        [bootstrap]: owner, [decision]: { body: report },
        [fabric]: () => {
          if (++reads > delayed) return { status: 403 }
          if (reads < delayed) return { body: inventory() }
          return { delay: 1000, body: phase === "preflight" ? inventory() : { revision: 8, data: { nodes: [] } } }
        },
        ["DELETE " + nodes + node.id + "?expected_revision=7"]: { body: { revision: 8 } },
      },
    })
    await a.waitFor("id:runtime-delete-node-1")
    await a.press("id:runtime-delete-node-1")
    await a.press("id:confirm")
    await a.waitFor("text:replacement")
    await a.waitFor("id:runtime-message")
    await a.wait(900)
    expect(a.shows("text:free")).toBe(true)
    expect(a.shows("id:confirm") || a.shows("id:runtime-node-add")).toBe(false)
    expect(words(a).includes("Lab A") || words(a).includes("更改已保存")).toBe(false)
    expect(sent(a).map(r => r.method)).toEqual(phase === "preflight" ? [] : ["DELETE"])
  })
}

test("inventory access cannot apply an edit after a same-revision node replacement", async () => {
  let changed = false
  const a = await panel({ [fabric]: () => ({ body: changed ? inventory({ label: "Lab B" }) : inventory() }) })
  await a.press("id:runtime-delete-node-1")
  changed = true
  await a.press("id:confirm")
  await a.waitFor("id:runtime-message")
  expect(sent(a)).toEqual([])
  expect(a.shows("id:confirm")).toBe(false)
  await a.press("id:runtime-refresh")
  await a.waitFor("text:Lab B")
  expect(a.enabled("id:runtime-delete-node-1")).toBe(true)
})

test("a dispatch expires separately from its mappings, with request latency deducted", async () => {
  const a = await panel({
    [decision]: { delay: 250, body: { ...dispatched, observed_at: "2026-08-12T12:01:28.500Z" } },
  })
  await a.waitUntil(() => words(a).includes("已派发 · Worker B"))
  expect(words(a).includes("1/4")).toBe(true)
  await a.waitUntil(() => !words(a).includes("Worker B"))
  expect(words(a).includes("reviewer → build")).toBe(true)
  expect(words(a).includes("1/4")).toBe(false)
  expect(sent(a)).toEqual([])
})

for (const [result, response] of [
  ["missing host support", { status: 404 }],
  ["access denied", { status: 403 }],
  ["transport failure", { error: "NeverReveal" }],
  ["malformed host", { body: { ...report, observed_at: null } }],
  ["malformed blocker", { body: { ...report, last_decision: { ...delivered, blockers: ["NeverReveal"] } } }],
  ["obsolete deadline", { body: { ...dispatched, observed_at: "2026-08-12T12:01:30.000Z" } }],
  ["reassigned role", { body: { ...dispatched, pool_bindings: { reviewer: "another" } } }],
] as const) test("host inventory survives a diagnostic with " + result, async () => {
  const a = await panel({ [decision]: response })
  await a.waitUntil(() => a.requests().some(r => r.url === decision))
  await a.wait(100)
  expect(words(a).includes("未知")).toBe(true)
  expect(words(a).includes("Worker B")).toBe(false)
  expect(words(a).includes("NeverReveal")).toBe(false)
  expect(a.enabled("id:runtime-node-add")).toBe(true)
  expect(sent(a)).toEqual([])
})

test("late diagnostic cannot restore an old pool after refreshing or override current permissions", async () => {
  let reads = 0
  const a = await panel({ [decision]: () => ++reads === 1
    ? { body: dispatched, delay: 900 } : { body: { observed_at, pool_bindings: {} } } })
  await a.waitUntil(() => reads === 1)
  await a.press("id:runtime-refresh")
  await a.waitFor("id:pool-delivery")
  await a.waitUntil(() => words(a).includes("未绑定角色"))
  await a.wait(1000)
  expect(words(a).includes("Worker B")).toBe(false)
  expect(words(a).includes("reviewer → build")).toBe(false)
  await a.press("id:owner")
  await a.waitUntil(() => !a.shows("id:pool-delivery"))
  expect(sent(a)).toEqual([])
})

for (const changedField of ["owner", "owner during preflight", "host version", "revision", "pool", "node", "already running", "cluster"]) {
  test("echo checks the reviewed selection again before sending after changed " + changedField, async () => {
    let review = false, allowed = true, replaced = false
    const a = await panel({
      [bootstrap]: () => !allowed ? { status: 403 } : !replaced ? owner
        : { body: { ...owner.body, server: { product: "bamboo", version: "another" } } },
      [fabric]: () => {
        if (!review) return { body: inventory() }
        if (changedField === "owner during preflight") allowed = false
        if (changedField === "host version") replaced = true
        if (changedField === "cluster") return { body: { revision: 7, data: { nodes: [node] } } }
        const fields = changedField === "pool" ? { deploy: { default_role: "other" } }
          : changedField === "node" ? { placement: { type: "ssh", host: "other.invalid" } }
          : changedField === "already running" ? { state: running } : {}
        return { body: inventory(fields, changedField === "revision" ? 8 : 7) }
      },
    })
    await a.press(check)
    review = true
    if (changedField === "owner") allowed = false
    await a.press("id:confirm")
    await a.waitFor("id:runtime-message")
    expect(words(a).includes(changedField.startsWith("owner") || replaced ? unknown : changed)).toBe(true)
    expect(sent(a)).toEqual([])
  })
}

for (const [situation, answer] of [
  ["wrong node", { body: { ...receipt, id: "another" } }],
  ["older revision", { body: { ...receipt, revision: 4 } }],
  ["missing worker", { body: { ...receipt, state: { status: "running", worker_id: " " } } }],
  ["reassigned worker", { body: { ...receipt, state: { ...running, worker_id: "another" } } }],
  ["reassigned pool", { body: { ...receipt, data: inventory({ deploy: { default_role: "other" } }).data } }],
  ["changed trust roots", { body: { ...receipt, data: inventory({ state: running, deploy: { ...node.deploy, tls_ca_cert: "NeverReveal" } }).data } }],
  ["conflicting nested worker", { body: { ...receipt, data: inventory({ state: { ...running, worker_id: "different" } }).data } }],
  ["conflict", { status: 409 }],
  ["lost reply", { error: "NeverReveal" }],
  ["owner revoked", { status: 403 }],
] as const) test("echo never repeats after a receipt with " + situation, async () => {
  let started = false
  const a = await panel({
    [fabric]: () => ({ body: started ? inventory({ state: running }, 8) : inventory() }),
    [echo]: () => { started = true; return answer },
  })
  await a.press(check)
  await a.press("id:confirm")
  await a.waitFor("id:runtime-message")
  expect(words(a).includes(situation === "conflict" ? changed : unknown)).toBe(true)
  expect(words(a).includes(verified)).toBe(false)
  expect(words(a).includes("NeverReveal")).toBe(false)
  expect(a.shows(check)).toBe(false)
  if (situation !== "owner revoked") expect(a.enabled("id:runtime-stop-node-1")).toBe(true)
  expect(sent(a).length).toBe(1)
})

for (const change of ["pool", "label", "TLS roots", "old inventory", "lost inventory", "owner"]) {
  test("echo never reports success from an unrelated readback after " + change, async () => {
    let started = false
    const a = await panel({
      [bootstrap]: () => started && change === "owner" ? { status: 403 } : owner,
      [fabric]: () => {
        if (!started) return { body: inventory() }
        if (change === "lost inventory") return { error: "NeverReveal" }
        const fields = change === "pool" ? { deploy: { default_role: "another" } }
          : change === "TLS roots" ? { deploy: { ...node.deploy, tls_ca_cert: "NeverReveal" } }
          : change === "label" ? { label: "another" } : {}
        return { body: inventory({ state: running, ...fields }, change === "old inventory" ? 7 : change === "TLS roots" ? 9 : 8) }
      },
      [echo]: () => { started = true; return { body: receipt } },
    })
    await a.press(check)
    await a.press("id:confirm")
    await a.waitFor("id:runtime-message")
    expect(words(a).includes(unknown)).toBe(true)
    expect(words(a).includes(verified)).toBe(false)
    expect(words(a).includes("NeverReveal")).toBe(false)
    expect(sent(a).length).toBe(1)
  })
}

for (const [locale, title, start] of [
  ["zh-CN", "调度", "开始检查"], ["en-US", "Pool scheduling", "Start check"],
  ["zh-TW", "排程", "開始檢查"], ["fr-FR", "Planification", "Lancer le test"],
  ["ja-JP", "スケジューリング", "確認を開始"], ["hi-IN", "शेड्यूलिंग", "जाँच शुरू करें"],
]) test("cluster diagnostics and explicit confirmation use the selected language in a narrow panel · " + locale, async () => {
  const a = await panel({}, locale, 490)
  await a.waitFor("text:" + title)
  await a.press(check)
  await a.waitFor("text:" + start)
  expect(words(a).includes("Lab A · node-1 · build")).toBe(true)
  await a.keyboard.press("escape")
  await a.waitUntil(() => !a.shows("id:confirm"))
  expect(sent(a)).toEqual([])
})

for (const change of ["switch", "owner", "replace"]) {
  test("an echo reply from the previous service is ignored after " + change, async () => {
    const next = (key: string) => key.replace("19321", "19322")
    const a = await open("./RuntimePoolFixture.tsx", {
      platform: "macos", width: 950, height: 950, host: { params: { change } },
      network: {
        [bootstrap]: owner, [decision]: { body: report }, [fabric]: { body: inventory() },
        [next(bootstrap)]: owner, [next(decision)]: { body: report }, [next(fabric)]: { body: inventory() },
        [echo]: { delay: 1100, body: receipt },
      },
    })
    await a.waitUntil(() => a.shows(check) && a.enabled(check))
    await a.press(check)
    await a.press("id:confirm")
    await a.waitFor("text:replacement")
    await a.waitFor("text:free")
    await a.wait(900)
    expect(a.shows("id:confirm")).toBe(false)
    expect(a.shows("id:runtime-message")).toBe(false)
    expect(a.shows(check)).toBe(change !== "owner")
    expect(sent(a).map(r => r.url)).toEqual([echo.slice(5)])
  })
}

test("a connection change during inventory verification prevents the echo request", async () => {
  let reads = 0
  const a = await open("./RuntimePoolFixture.tsx", {
    platform: "macos", width: 950, height: 950, host: { params: { change: "replace" } },
    network: {
      [bootstrap]: owner, [decision]: { body: report },
      [fabric]: () => ({ delay: ++reads === 2 ? 970 : 0, body: inventory() }),
    },
  })
  await a.waitUntil(() => a.shows(check) && a.enabled(check))
  await a.press(check)
  await a.press("id:confirm")
  await a.waitFor("text:replacement")
  await a.waitFor("text:free")
  await a.wait(850)
  expect(a.shows("id:confirm")).toBe(false)
  expect(a.shows("id:runtime-message")).toBe(false)
  expect(sent(a)).toEqual([])
})

test("replacement deployments are disabled for existing workers, unresolved failures and disabled nodes", async () => {
  const blocked = [
    { state: running }, { state: { status: "unreachable" } }, { state: { status: "deploying" } },
    { state: { status: "failed", worker_id: "prior" } }, { state: { status: "failed", remote_pid: 103 } },
    { enabled: false }, { state: {} }, { deploy: { default_role: "invalid/role" } },
  ]
  const a = await panel({
    [fabric]: { body: { revision: 7, data: { nodes: blocked.map((item, id) => ({ ...node, ...item, id: "blocked-" + id })) } } },
  })
  for (let i = 0; i < blocked.length; i++) {
    expect(a.shows("id:runtime-echo-blocked-" + i)).toBe(false)
    expect(a.shows("id:runtime-deploy-blocked-" + i)).toBe(false)
    expect(a.shows("id:runtime-stop-blocked-" + i)).toBe(i < 5)
  }
  expect(sent(a)).toEqual([])
})

test("echo and stop stay separate from a regular deployment and never imply a real task dispatch", async () => {
  let snapshot = inventory({ deploy: {} })
  const chosen = "Lab A · node-1 · general-purpose"
  const stopped = { status: "stopped" }
  const deploy = "POST " + nodes + "node-1/deploy?expected_revision=9"
  const stop = "POST " + nodes + "node-1/stop?expected_revision=8"
  const a = await panel({
    [fabric]: () => ({ body: snapshot }),
    [decision]: { body: { observed_at, pool_bindings: {} } },
    [echo]: () => {
      snapshot = inventory({ state: running, deploy: {} }, 8)
      return { body: { ...receipt, data: snapshot.data } }
    },
    [stop]: () => {
      snapshot = inventory({ state: stopped, deploy: {} }, 9)
      return { body: { id: node.id, state: stopped, ...snapshot } }
    },
    [deploy]: () => {
      snapshot = inventory({ state: running, deploy: {} }, 10)
      return { body: { id: node.id, state: running, ...snapshot } }
    },
  })
  await a.press(check)
  await a.waitFor("text:" + chosen)
  await a.press("id:confirm")
  await a.waitUntil(() => words(a).includes(verified))
  await a.press("id:runtime-stop-node-1")
  await a.press("id:confirm")
  await a.waitUntil(() => words(a).includes("主机已记录停止请求。"))
  await a.press("id:runtime-deploy-node-1")
  await a.press("id:confirm")
  await a.waitUntil(() => words(a).includes("Worker 已部署并连接。"))
  expect(sent(a).map(r => r.url)).toEqual([echo, stop, deploy].map(route => route.slice(5)))
  expect(words(a).includes("已派发")).toBe(false)
})

for (const situation of ["first observation", "replaced", "preflight drift", "readback drift", "missing envelope"]) {
  test("an existing Host can record a first identity only in the confirmed snapshot · " + situation, async () => {
    const original = "fixture-original", observed = "fixture-observed", other = "fixture-other"
    const target = (fingerprint?: string, started = false) => inventory({
      placement: {
        type: "ssh", host: "fixture.invalid", port: 2244, username: "fixture",
        auth: { method: "password" }, host_key_fingerprint: fingerprint,
      },
      ...(started ? { state: running } : {}),
    }, started ? 8 : 7)
    let before = target(situation === "replaced" ? original : undefined)
    const a = await panel({
      [fabric]: () => ({ body: before }),
      [echo]: () => {
        before = target(situation === "readback drift" ? other : observed, true)
        return { body: situation === "missing envelope" ? receipt : { ...receipt, data: target(observed, true).data } }
      },
    })
    await a.press(check)
    if (situation === "preflight drift") before = target(other)
    await a.press("id:confirm")
    await a.waitFor("id:runtime-message")
    expect(words(a).includes(verified)).toBe(situation === "first observation")
    expect(words(a).includes("fixture-")).toBe(false)
    expect(sent(a).length).toBe(situation === "preflight drift" ? 0 : 1)
  })
}

for (const changed of ["owner", "version"]) {
  test("delayed decisions are discarded when the Host changes " + changed + " during the read", async () => {
    let reading = false
    const a = await panel({
      [bootstrap]: () => !reading ? owner : changed === "owner" ? { status: 403 }
        : { body: { ...owner.body, server: { product: "bamboo", version: "changed" } } },
      [decision]: () => { reading = true; return { body: dispatched, delay: 220 } },
    })
    await a.waitUntil(() => reading)
    await a.wait(450)
    expect(words(a).includes("Worker B")).toBe(false)
    expect(words(a).includes("reviewer → build")).toBe(false)
    expect(sent(a)).toEqual([])
  })
}

test("editing a node preserves its existing TLS roots without exposing their path", async () => {
  const tls_ca_cert = "/fixture/NeverReveal.pem"
  let saved = inventory({ deploy: { ...node.deploy, tls_ca_cert } })
  const a = await panel({
    [fabric]: () => ({ body: saved }),
    ["PUT " + nodes + node.id]: r => {
      const body = JSON.parse(r.body!)
      saved = inventory({ label: body.label, deploy: body.deploy }, 8)
      return { body: { node_id: node.id, revision: 8 } }
    },
  })
  await a.press("id:runtime-edit-node-1")
  await a.clear("id:catalog-field-label")
  await a.type("id:catalog-field-label", "Renamed")
  expect(words(a).includes("NeverReveal")).toBe(false)
  await a.press("id:confirm")
  expect(words(a).includes("NeverReveal")).toBe(false)
  await a.press("id:confirm")
  await a.waitFor("text:更改已保存")
  expect(sent(a).length).toBe(1)
  expect(JSON.parse(sent(a)[0].body!).deploy.tls_ca_cert).toBe(tls_ca_cert)
  expect(words(a).includes("NeverReveal")).toBe(false)
})
