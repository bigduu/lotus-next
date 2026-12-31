import { expect, open, test, type OpenOptions } from "nsh/test"
import { bootstrap } from "./ProjectGoalFixture"
import { api, approvals, envelope, inspection, owner, permission, request, row, runner, scope, session, snapshot, view, work, worker } from "./ProjectParityNetwork"

async function start(extra: Exclude<OpenOptions["network"], string | null | undefined> = {}) {
  const app = await open("./SupervisorDockFixture.tsx", {
    platform: "macos", width: 1320, height: 970,
    network: {
      [api + "bootstrap"]: { body: bootstrap },
      [owner]: { headers: { etag: '"5"' }, body: { session } },
      [approvals]: { body: { approvals: [] } },
      [work + "scope"]: { body: scope },
      ["POST " + work + "search"]: { body: { ...envelope, data: [row] } },
      ["POST " + work + "inspect"]: { body: inspection },
      ...extra,
    },
  })
  await app.waitFor("id:inbox-refresh")
  await app.waitUntil(() => app.enabled("id:inbox-refresh"))
  return app
}

function readOnly(app: Awaited<ReturnType<typeof start>>) {
  expect(app.requests().filter(r => r.method !== "GET" &&
    !(r.method === "POST" && [work + "search", work + "inspect"].includes(r.url)))).toEqual([])
}

test("Supervisor opened from the header before the stream connects loads on readiness", async () => {
  const app = await start()
  await app.press("id:session-work")
  await app.waitFor("id:right-panel")
  expect(app.requests().some(r => r.url === work + "scope")).toBe(false)
  await app.press("id:stream")
  await app.waitFor("id:global-ticket-w")
  expect(app.enabled("id:work-answer-r")).toBe(true)
  readOnly(app)
})

test("a stream gap during Supervisor session verification cannot leave the dock locked", async () => {
  let delayed = false
  const app = await start({
    [owner]: () => ({ headers: { etag: '"5"' }, body: { session }, delay: delayed ? 500 : 0 }),
  })
  await app.press("id:stream")
  await app.waitFor("id:decision-w")
  const reads = () => app.requests().filter(r => r.url === owner).length
  const before = reads()
  delayed = true
  await app.press("id:session-work")
  await app.waitUntil(() => reads() > before)
  await app.press("id:stream")
  await app.wait(550)
  delayed = false
  await app.press("id:stream")
  await app.waitFor("id:global-ticket-w")
  expect(app.enabled("id:work-answer-r")).toBe(true)
  readOnly(app)
})

test("reconnecting rechecks the active request and keeps superseded questions read-only", async () => {
  let outdated = false
  const current = () => outdated ? { ...envelope, snapshot: { ...snapshot, seq: 5, commit: "B" }, index_seq: 5 } : envelope
  const app = await start({
    [work + "scope"]: () => ({ body: { ...scope, overview: { ...scope.overview, ...current() } } }),
    ["POST " + work + "search"]: () => ({ body: { ...current(), data: [row] } }),
    ["POST " + work + "inspect"]: () => ({ body: outdated ? { ...current(), data: [
      { ...view, ticket: { ...view.ticket, generation: 1, record_revision: 3 } },
    ] } : inspection }),
  })
  await app.press("id:stream")
  await app.waitFor("id:decision-w")
  await app.press("id:decision-w")
  await app.waitFor("id:work-answer-r")
  await app.press("id:stream")
  outdated = true
  await app.press("id:stream")
  await app.waitUntil(() => app.count("id:global-ticket-w") === 1 && app.count("id:work-answer-r") === 0)
  expect(app.count("id:work-reference-r")).toBe(0)
  expect(app.count("id:supervisor-all")).toBe(1)
  readOnly(app)
})

test("a late pre-gap inspection cannot re-enable a closed request", async () => {
  let reads = 0
  const app = await start({
    ["POST " + work + "inspect"]: () => ++reads === 1 ? { delay: 600, body: inspection } : {
      body: { ...envelope, data: [{ ...view, requests: [{ ...request, status: "answered" }] }] },
    },
  })
  await app.press("id:session-work")
  await app.press("id:stream")
  await app.waitUntil(() => reads === 1)
  await app.press("id:stream")
  await app.waitFor("id:work-reconnecting")
  await app.press("id:stream")
  await app.waitFor("id:global-ticket-w")
  await app.wait(650)
  expect(reads).toBe(2)
  expect(app.count("id:work-answer-r")).toBe(0)
  expect(app.count("id:work-reference-r")).toBe(0)
  readOnly(app)
})

test("a stream gap never rolls back the last verified scope", async () => {
  let previous = false
  const app = await start({
    [work + "scope"]: () => ({ body: previous ? { ...scope, overview: {
      ...scope.overview, snapshot: { ...snapshot, seq: 3, commit: "earlier" },
    } } : scope }),
  })
  await app.press("id:session-work")
  await app.press("id:stream")
  await app.waitFor("id:work-answer-r")
  await app.press("id:stream")
  previous = true
  const searches = () => app.requests().filter(r => r.url === work + "search").length
  const before = searches()
  await app.press("id:stream")
  await app.waitFor("id:supervisor-work-error")
  expect(searches()).toBe(before)
  expect(app.count("id:work-answer-r")).toBe(0)
  readOnly(app)
})

test("closing the board and opening the same decision again restores focus without touching the main draft", async () => {
  const app = await start()
  await app.press("id:stream")
  await app.waitFor("id:decision-w")
  await app.type("id:message-input", "Keep my draft")
  await app.press("id:decision-w")
  await app.waitFor("id:supervisor-all")
  expect(app.count("id:decision-w")).toBe(0)
  await app.press("id:supervisor-all")
  await app.waitFor("id:supervisor-work-query")
  await app.press("id:close-panel")
  await app.waitFor("id:decision-w")
  await app.press("id:decision-w")
  await app.waitFor("id:supervisor-all")
  expect(app.count("id:supervisor-work-query")).toBe(0)
  expect(app.value("id:message-input")).toBe("Keep my draft")
  readOnly(app)
})

for (const change of ["none", "question", "authority", "revoked", "reopened"]) {
  test("only the same verified question can recover unsent text after reconnect · " + change, async () => {
    let reconnect = false, denied = false
    const current = () => !reconnect || change !== "authority" ? envelope : {
      ...envelope, snapshot: { ...snapshot, authority_epoch: 3, commit: "C" },
    }
    const app = await start({
      [owner]: () => denied ? { status: 403 } : { headers: { etag: '"5"' }, body: { session } },
      [work + "scope"]: () => ({ body: { ...scope, overview: { ...scope.overview, ...current() } } }),
      ["POST " + work + "search"]: () => ({ body: { ...current(), data: [row] } }),
      ["POST " + work + "inspect"]: () => ({ body: { ...current(), data: [
        reconnect && change === "question" ? { ...view, requests: [{ ...request, prompt: "New question", prompt_revision: 2 }] } : view,
      ] } }),
    })
    await app.press("id:stream")
    await app.waitFor("id:decision-w")
    await app.press("id:session-work")
    await app.waitFor("id:global-focus-w")
    await app.press("id:global-focus-w")
    await app.waitFor("id:supervisor-all")
    await app.press("id:work-answer-r")
    await app.type("id:work-answer", "Unsent")
    await app.keyboard.press("meta+j")
    await app.waitFor("id:work-reconnecting")
    reconnect = true
    denied = change === "revoked"
    if (change === "reopened") await app.press("id:close-panel")
    await app.press("id:stream")
    if (change === "reopened") {
      await app.waitFor("id:decision-w")
      await app.press("id:decision-w")
    }
    if (denied) {
      await app.waitFor("id:work-reconnect")
      expect(app.count("id:global-ticket-w")).toBe(0)
      denied = false
      await app.press("id:work-reconnect")
    }
    await app.waitFor("id:supervisor-all")
    expect(app.count("id:work-answer")).toBe(0)
    await app.press("id:work-answer-r")
    await app.waitFor("id:work-answer")
    expect(app.value("id:work-answer")).toBe(change === "none" ? "Unsent" : "")
    readOnly(app)
  })
}

const message = "A private answer"
type App = Awaited<ReturnType<typeof start>>
async function writeAnswer(app: App, value = message) {
  await app.press("id:stream")
  await app.waitFor("id:decision-w")
  await app.press("id:decision-w")
  await app.waitFor("id:work-answer-r")
  await app.press("id:work-answer-r")
  await app.type("id:work-answer", value)
}

async function reconnect(app: App) {
  await app.keyboard.press("meta+j")
  await app.waitFor("id:work-reconnecting")
  await app.press("id:stream")
  await app.waitFor("id:global-ticket-w")
  expect(app.count("id:work-answer")).toBe(0)
  expect(app.count("id:confirm")).toBe(0)
}

for (const stage of ["scope", "inspect"]) {
  test("Supervisor reply gap before POST preserves editable text · " + stage, async () => {
    let delay = false, admitted = false
    const app = await start({
      [(stage === "inspect" ? "POST " : "") + work + stage]: () => {
        admitted = delay
        return { delay: delay ? 900 : 0, body: stage === "inspect" ? inspection : scope }
      },
    })
    await writeAnswer(app)
    delay = true
    await app.press("id:confirm")
    await app.waitUntil(() => admitted)
    delay = false
    await reconnect(app)
    await app.wait(950)
    expect(app.count("id:work-uncertain-r")).toBe(0)
    await app.press("id:work-answer-r")
    expect(app.value("id:work-answer")).toBe(message)
    expect(app.enabled("id:work-answer")).toBe(true)
    readOnly(app)
  })
}

test("Supervisor reply gap after POST needs explicit retry of the original answer and operation", async () => {
  const sent: string[] = []
  const app = await start({
    ["POST " + work + "requests/respond"]: r => {
      sent.push(r.body!)
      return { delay: sent.length === 1 ? 900 : 0, body: {
        operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5,
      } }
    },
  })
  await writeAnswer(app)
  await app.press("id:confirm")
  await app.waitUntil(() => sent.length === 1)
  await reconnect(app)
  await app.waitFor("id:work-retry-r")
  expect(app.count("id:work-answer-r")).toBe(0)
  expect(app.count("id:work-reference-r")).toBe(0)
  expect(app.count("id:work-retry-answer")).toBe(0)
  await app.press("id:work-retry-r")
  await app.waitFor("id:confirm")
  expect(app.count("id:work-retry-answer")).toBe(1)
  expect(app.texts()).toContain(message)
  expect(app.count("id:work-answer")).toBe(0)
  await app.press("id:cancel")
  await app.press("id:work-retry-r")
  await app.waitFor("id:work-retry-answer")
  expect(app.texts()).toContain(message)
  expect(sent.length).toBe(1)
  await app.press("id:confirm")
  await app.waitFor("id:supervisor-receipt")
  expect(sent.length).toBe(2)
  expect(sent[1]).toBe(sent[0])
  expect(JSON.stringify(app.storage()).includes(message)).toBe(false)
})

for (const change of ["denied", "new prompt", "new panel"]) {
  test("Supervisor reply gap never discloses an unconfirmed answer after " + change, async () => {
    let denied = false, changed = false
    const app = await start({
      ["POST " + work + "requests/respond"]: { status: 503 },
      [api + "bootstrap"]: () => denied ? { status: 403 } : { body: bootstrap },
      ["POST " + work + "inspect"]: () => ({ body: !changed ? inspection : { ...envelope, data: [
        { ...view, requests: [{ ...request, prompt: "New question" }] },
      ] } }),
    })
    await writeAnswer(app)
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-work-error")
    await reconnect(app)
    await app.waitFor("id:work-retry-r")
    if (change === "new panel") {
      await app.press("id:close-panel")
      await app.press("id:session-work")
    } else {
      if (change === "denied") {
        denied = true
        await app.press("id:supervisor-work")
        await app.waitFor("id:supervisor-work-error")
        denied = false
      } else changed = true
      await app.press("id:supervisor-work")
    }
    await app.waitFor("id:work-uncertain-r")
    expect(app.count("id:work-answer-r")).toBe(0)
    expect(app.count("id:work-retry-r")).toBe(0)
    expect(app.texts().join("").includes(message)).toBe(false)
    expect(app.requests().filter(r => r.url === work + "requests/respond").length).toBe(1)
  })
}

for (const denial of ["401", "403", "scope"]) {
  test("Supervisor reply gap followed by a denied manual refresh clears private text · " + denial, async () => {
    let denied = false
    const app = await start({
      [api + "bootstrap"]: () => denied && denial !== "scope" ? { status: Number(denial) } : { body: bootstrap },
      [work + "scope"]: () => ({ body: denied && denial === "scope"
        ? { available: false, readable: false, availability: { kind: "forbidden" } } : scope }),
    })
    await writeAnswer(app)
    await reconnect(app)
    denied = true
    await app.press("id:supervisor-work")
    await app.waitFor("id:supervisor-work-error")
    expect(app.count("id:work-answer-r")).toBe(0)
    denied = false
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    expect(app.value("id:work-answer")).toBe("")
    readOnly(app)
  })
}

for (const change of ["read-only", "epoch", "withdrawn", "capabilities", "unreadable"]) {
  test("Supervisor reply gap during final authority verification clears edits on " + change, async () => {
    let changed = false
    const app = await start({
      [work + "scope"]: () => ({ body: !changed ? scope : change === "withdrawn"
        ? { ...scope, mutation_enabled: false, capabilities: {} }
        : change === "capabilities" ? { ...scope, capabilities: { ...scope.capabilities, ticket_scope_v1: false } }
        : change === "unreadable" ? { ...scope, mutation_enabled: false, readable: false }
        : change === "read-only"
        ? { ...scope, mutation_enabled: false }
        : { ...scope, overview: { ...scope.overview, snapshot: { ...snapshot, authority_epoch: 3 } } } }),
    })
    await writeAnswer(app)
    changed = true
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-work-error")
    changed = false
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    expect(app.value("id:work-answer")).toBe("")
    readOnly(app)
  })
}

test("Supervisor reply gap keeps two edits separate and cancel only discards the selected answer", async () => {
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: {
      ...scope.overview, data: { ...scope.overview.data, open_questions: 2 },
    } } },
    ["POST " + work + "inspect"]: { body: { ...envelope, data: [
      { ...view, requests: [request, { ...request, id: "s", prompt: "Second question" }] },
    ] } },
  })
  await writeAnswer(app)
  await reconnect(app)
  await app.press("id:work-answer-s")
  expect(app.value("id:work-answer")).toBe("")
  await app.type("id:work-answer", "Other text")
  await reconnect(app)
  await app.press("id:work-answer-s")
  expect(app.value("id:work-answer")).toBe("Other text")
  await app.press("id:cancel")
  await app.press("id:work-answer-r")
  expect(app.value("id:work-answer")).toBe(message)
  await app.press("id:cancel")
  await app.press("id:work-answer-s")
  expect(app.value("id:work-answer")).toBe("")
  readOnly(app)
})

const respond = "POST " + work + "requests/respond"
for (const status of [400, 409, 412, 422]) {
  test("Supervisor reply refusal preserves the exact edit until a new confirmation · " + status, async () => {
    const sent: string[] = []
    const app = await start({
      [respond]: r => {
        sent.push(r.body!)
        return sent.length === 1 ? { status } : { body: {
          operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5,
        } }
      },
    })
    const original = "  " + message + "  "
    await writeAnswer(app, original)
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-work-error")
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-answer-r")
    expect(app.count("id:confirm")).toBe(0)
    expect(app.count("id:work-uncertain-r")).toBe(0)
    await app.press("id:work-answer-r")
    expect(app.value("id:work-answer")).toBe(original)
    await app.type("id:work-answer", "corrected")
    const revised = app.value("id:work-answer")?.trim()
    expect(revised).toContain("corrected")
    expect(sent.length).toBe(1)
    expect(JSON.parse(sent[0]).decision.answer).toBe(message)
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-receipt")
    expect(sent.length).toBe(2)
    expect(JSON.parse(sent[1]).decision.answer).toBe(revised)
    expect(JSON.parse(sent[1]).operation_id === JSON.parse(sent[0]).operation_id).toBe(false)
    expect(JSON.stringify(app.storage()).includes(message)).toBe(false)
  })
}

for (const change of ["forbidden", "different question", "new panel"]) {
  test("Supervisor reply refusal does not transfer an edit · " + change, async () => {
    let replaced = false
    const app = await start({
      [respond]: { status: change === "forbidden" ? 403 : 409 },
      ["POST " + work + "inspect"]: () => ({ body: !replaced ? inspection : { ...envelope, data: [
        { ...view, requests: [{ ...request, prompt: "Another question" }] },
      ] } }),
    })
    await writeAnswer(app)
    await app.press("id:confirm")
    await app.waitFor("id:supervisor-work-error")
    if (change === "new panel") {
      await app.press("id:close-panel")
      await app.press("id:session-work")
    } else {
      replaced = change === "different question"
      await app.press("id:supervisor-work")
    }
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    expect(app.value("id:work-answer")).toBe("")
    expect(app.requests().filter(r => r.url === work + "requests/respond").length).toBe(1)
  })
}

test("Supervisor reply refusal after an unknown receipt cannot unlock a different answer", async () => {
  const sent: string[] = []
  const app = await start({
    [respond]: r => { sent.push(r.body!); return { status: sent.length === 1 ? 503 : 422 } },
  })
  await writeAnswer(app)
  await app.press("id:confirm")
  for (let i = 0; i < 2; i++) {
    await app.waitFor("id:supervisor-work-error")
    await app.press("id:supervisor-work")
    await app.waitFor("id:work-retry-r")
    await app.press("id:work-retry-r")
    await app.waitFor("id:work-retry-answer")
    expect(app.texts()).toContain(message)
    expect(app.count("id:work-answer")).toBe(0)
    if (i === 0) await app.press("id:confirm")
  }
  expect(sent.length).toBe(2)
  expect(sent[1]).toBe(sent[0])
})

const disabled = {
  available: false, readable: false, mutation_enabled: false, dispatch_enabled: false,
  availability: { kind: "disabled", reason_code: "ticket_mutation_disabled" },
}
for (const stage of ["confirm", "refresh", "reconnect", "network", "unknown"]) {
  test("Supervisor reply refusal clears text only for a confirmed disabled scope · " + stage, async () => {
    let changed = false
    const app = await start({
      [work + "scope"]: () => !changed ? { body: scope } : stage === "network" ? { status: 503 } :
        { body: stage === "unknown" ? { ...disabled, availability: { kind: "unknown" } } : disabled },
    })
    await writeAnswer(app)
    if (stage === "reconnect") {
      await app.keyboard.press("meta+j")
      await app.waitFor("id:work-reconnecting")
      changed = true
      await app.press("id:stream")
      await app.waitFor("text:Bamboo 未启用工单功能。请在服务端启用后刷新。")
      changed = false
      await reconnect(app)
    } else {
      if (stage !== "confirm") await reconnect(app)
      changed = true
      await app.press(stage === "confirm" ? "id:confirm" : "id:supervisor-work")
      await app.waitFor("id:supervisor-work-error")
      if (stage === "confirm" || stage === "refresh")
        expect(app.texts()).toContain("Bamboo 未启用工单功能。请在服务端启用后刷新。")
      changed = false
      await app.press("id:supervisor-work")
    }
    await app.waitFor("id:work-answer-r")
    await app.press("id:work-answer-r")
    expect(app.value("id:work-answer")).toBe(stage === "network" || stage === "unknown" ? message : "")
    readOnly(app)
  })
}

const card = { title: "Review one", session_id: "one", created_at: runner.created_at, pending: permission }
const pendingURL = api + "respond/one/pending"
const answerURL = worker + "/permission-decisions"

async function replaceLogin(app: Awaited<ReturnType<typeof start>>) {
  await app.keyboard.press("meta+i")
  await app.waitFor("id:replaced-login")
}

for (const state of ["list", "confirmation", "receipt", "ticket"]) {
  test("Supervisor retires the old inbox on a replacement login · " + state, async () => {
    let replaced = false
    const app = await start({
      [approvals]: () => ({ body: { approvals: [replaced ? { ...card, title: "Review two" } : card] } }),
      [worker]: { body: { session: runner } },
      [pendingURL]: { body: permission },
      ["POST " + answerURL]: r => ({ body: {
        success: true, replayed: false,
        receipt: { session_id: "one", decision: JSON.parse(r.body!) },
        resume: { success: true, auto_resume_status: "started" }, auto_resume_status: "started",
      } }),
    })
    await app.waitFor("id:inbox-one-deny_once")
    if (state === "confirmation" || state === "receipt") {
      await app.press("id:inbox-one-deny_once")
      await app.waitFor("id:confirm")
    }
    if (state === "receipt") {
      await app.press("id:confirm")
      await app.waitFor("id:inbox-receipt-one")
      await app.waitUntil(() => app.enabled("id:inbox-refresh"))
    } else if (state === "ticket") {
      await app.press("id:stream")
      await app.waitFor("id:decision-w")
    }
    const reads = () => app.requests().filter(r => r.url === approvals).length
    const count = reads()
    replaced = true
    await replaceLogin(app)
    for (const id of ["confirm", "decision-w", "inbox-receipt-one", "inbox-one-deny_once", "inbox-refresh"]) {
      expect(app.count("id:" + id)).toBe(0)
    }
    expect(reads()).toBe(count)
    await app.press("id:supervisor-reconnect")
    await app.waitFor("text:Review two")
    expect(reads()).toBe(count + 1)
    expect(app.requests().filter(r => r.url === answerURL).length).toBe(state === "receipt" ? 1 : 0)
  })
}

test("Supervisor abandons an approval being rechecked on a replacement login", async () => {
  let release!: () => void, responding = false
  const hold = new Promise<void>(resolve => { release = resolve })
  const app = await start({
    [approvals]: { body: { approvals: [card] } },
    [worker]: { body: { session: runner } },
    [pendingURL]: async () => {
      await hold
      responding = true
      return { body: permission }
    },
  })
  try {
    await app.press("id:inbox-one-deny_once")
    await app.press("id:confirm")
    await app.waitUntil(() => app.requests().some(r => r.url === pendingURL))
    await replaceLogin(app)
  } finally {
    release()
  }
  await app.waitUntil(() => responding && (app.shows("id:supervisor-reconnect") ||
    app.requests().some(r => r.url === answerURL) || app.shows("id:inbox-error")))
  expect(app.requests().filter(r => r.url === answerURL).length).toBe(0)
  await app.press("id:supervisor-reconnect")
  await app.waitFor("id:inbox-one-deny_once")
  expect(app.requests().filter(r => r.url === answerURL)).toEqual([])
})

test("a late Supervisor shortcut cannot open work after a replacement login", async () => {
  let release!: () => void, opening = false, returned = false
  const hold = new Promise<void>(resolve => { release = resolve })
  const app = await start({
    ["POST " + work + "inspect"]: async () => {
      if (opening && !returned) {
        await hold
        returned = true
      }
      return { body: inspection }
    },
  })
  await app.press("id:stream")
  await app.waitFor("id:decision-w")
  const count = () => app.requests().filter(r => r.url === work + "inspect").length
  const before = count()
  try {
    opening = true
    await app.press("id:decision-w")
    await app.waitUntil(() => count() > before)
    await replaceLogin(app)
  } finally {
    release()
  }
  await app.waitUntil(() => returned)
  expect(app.count("id:decision-w")).toBe(0)
  await app.press("id:supervisor-reconnect")
  await app.waitFor("id:decision-w")
  expect(app.count("id:right-panel")).toBe(0)
  await app.press("id:decision-w")
  await app.waitFor("id:work-answer-r")
  readOnly(app)
})

for (const [stage, shortcut] of [["owner", "o"], ["connection", "b"], ["session", "m"]]) {
  test("a replacement login while the Supervisor has no " + stage + " requires fresh entry", async () => {
    const app = await start()
    const toggle = () => app.keyboard.press("meta+shift+" + shortcut)
    const reads = () => app.requests().filter(r => r.url === approvals).length
    await toggle()
    await app.waitUntil(() => !app.count("id:inbox-refresh"))
    const before = reads()
    await replaceLogin(app)
    expect(app.count("id:supervisor-reconnect")).toBe(0)
    await toggle()
    await app.waitUntil(() => app.shows("id:supervisor-reconnect") || reads() > before)
    expect(reads()).toBe(before)
    expect(app.count("id:inbox-refresh")).toBe(0)
    await app.press("id:supervisor-reconnect")
    await app.waitUntil(() => app.shows("id:inbox-refresh") && app.enabled("id:inbox-refresh"))
    expect(reads()).toBe(before + 1)
    readOnly(app)
  })
}

test("Supervisor waits for first admission and resumes same-account refreshes without extra prompts", async () => {
  const app = await start()
  const reads = () => app.requests().filter(r => r.url === approvals).length
  const visible = () => app.shows("id:inbox-refresh") && app.enabled("id:inbox-refresh")
  await app.keyboard.press("meta+shift+k")
  await app.waitUntil(() => !app.count("id:inbox-refresh"))
  await app.keyboard.press("meta+shift+o")
  await app.keyboard.press("meta+shift+k")
  const before = reads()
  await replaceLogin(app)
  expect(reads()).toBe(before)
  expect(app.count("id:supervisor-reconnect")).toBe(0)
  await app.keyboard.press("meta+shift+o")
  await app.waitUntil(visible)
  expect(reads()).toBe(before + 1)
  await app.keyboard.press("meta+shift+b")
  await app.waitUntil(() => !app.count("id:inbox-refresh"))
  await app.keyboard.press("meta+shift+b")
  await app.waitUntil(visible)
  expect(reads()).toBe(before + 2)
  readOnly(app)
})
