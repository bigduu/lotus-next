import { expect, test, type App } from "nsh/test"
import { api, bootstrap, endpoint, goal, goalSession, manager, now, preview, project, snapshot, type Network } from "./ProjectGoalFixture"
import { binding, envelope, inspection, request, scope, ticket, view } from "./ProjectParityNetwork"
import { supervisorId } from "./ProjectService"

const inbox = api + "personal/project-reports"
const work = api + "tickets/"
const owner = api + "bootstrap", manifest = api + "projects/alpha"
const inspect = work + "inspect", respond = work + "requests/respond"
const field = "id:work-answer", confirm = "id:confirm"
const input = "  Review the package  "
const readFailed = "text:读取失败，请检查 Bamboo 连接后重试。"
const unknown = "text:操作结果未确认，请先刷新核对。"
const writes = (app: App) => app.requests().filter(r => r.method === "POST" && r.url === respond)
const report = {
  id: "first", kind: "progress", project_id: project.id, goal_id: "objective", created_at: now, text: "进展", read: false,
}
const active = snapshot({
  ...goal(), mode: "manage", ticket_ids: [], planned_tickets: [ticket.id], expires_at: "2100-01-01T00:00:00Z",
})
const board = {
  ...envelope, data: {
    project_id: project.id, rows: [{ ticket, stage: "todo" }],
    counts: { doing: 0, done: 0, todo: 1, total: 1, testing: 0, cancelled: 0, blocked: 0 },
  },
}

async function press(app: App, id: string) {
  await app.waitUntil(() => app.shows(id) && app.enabled(id))
  await app.press(id)
}

async function edit(personal: boolean, routes: Network, entry = "./App.tsx") {
  const app = await preview({
    [endpoint]: { body: active },
    [inbox]: { body: { revision: "inbox", reports: [report] } },
    [inbox + "/status"]: { body: { unread: 1 } },
    [work + "scope"]: { body: scope },
    ["POST " + work + "project-board"]: { body: board },
    ["POST " + inspect]: { body: inspection },
    ["POST " + respond]: r => ({
      body: { operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5 },
    }),
    ...routes,
  }, 1180, personal ? supervisorId : manager, "zh-CN", entry)
  if (personal) {
    await press(app, "id:open-project-reports")
    await press(app, "id:report-open-first")
  } else await press(app, "id:open-project-goals")
  await press(app, "id:plan-open-1")
  await press(app, "id:work-answer-" + request.id)
  await app.waitFor(field)
  await app.type(field, input)
  expect(app.value(field)).toBe(input)
  return app
}

async function interrupted(app: App) {
  await press(app, confirm)
  await app.waitUntil(() => app.shows(readFailed) || app.shows("id:work-error"))
  expect(writes(app)).toEqual([])
  expect(app.value(field)).toBe(input)
  expect(app.shows(readFailed)).toBe(true)
  expect(app.shows(unknown)).toBe(false)
  await app.waitUntil(() => app.enabled(confirm))
}

for (const entry of ["manager", "report"]) {
  for (const step of ["owner", "project", "scope", "inspect"]) {
    test(entry + " keeps an unsent answer across failed " + step + " checks and rechecks on explicit retry", async () => {
      let offline = false
      const app = await edit(entry === "report", {
        [owner]: () => offline && step === "owner" ? { status: 503 } : { body: bootstrap },
        [manifest]: () => offline && step === "project" ? { status: 503 } : { body: project },
        [work + "scope"]: () => offline && step === "scope" ? { status: 503 } : { body: scope },
        ["POST " + inspect]: () => offline && step === "inspect" ? { status: 503 } : { body: inspection },
      })
      offline = true
      await interrupted(app)
      offline = false
      const before = app.requests().length
      await press(app, confirm)
      await app.waitFor("text:已提交，请刷新查看结果。")
      const steps = [owner, manifest, work + "scope", inspect, respond]
      const retry = app.requests().slice(before).map(r => r.url).filter(url => steps.includes(url))
      expect(retry.slice(0, steps.length)).toEqual(steps)
      expect(writes(app).length).toBe(1)
      const command = JSON.parse(writes(app)[0].body!)
      expect(command.binding).toEqual(binding)
      expect(command.expected_seq).toBe(envelope.snapshot.seq)
      expect(command.target.request_id).toBe(request.id)
      expect(command.decision).toEqual({ kind: "question", answer: input.trim() })
      expect(app.count(field) + app.count(confirm) + app.count(unknown)).toBe(0)
    })
  }

  test(entry + " never restores or resends an answer when the write receipt is lost", async () => {
    const app = await edit(entry === "report", { ["POST " + respond]: { status: 503 } })
    await press(app, confirm)
    await app.waitFor(unknown)
    expect(app.count(field) + app.count(confirm) + app.count(readFailed)).toBe(0)
    await press(app, "id:work-refresh")
    await app.waitFor("id:ticket-" + ticket.id)
    expect(writes(app).length).toBe(1)
  })
}

for (const change of ["owner", "project", "scope", "ticket", "prompt", "denied"]) {
  test("retry cannot send a reply after access loss or a revision change · " + change, async () => {
    let phase: "opening" | "offline" | "retry" = "opening"
    const app = await edit(true, {
      [owner]: () => phase === "retry" && change === "owner" ? { status: 401 } : { body: bootstrap },
      [manifest]: () => ({ body: phase === "retry" && change === "project" ? { ...project, revision: 8 } : project }),
      [work + "scope"]: () => ({ body: phase === "retry" && change === "scope"
        ? { ...scope, binding: { ...binding, binding_revision: 7 } } : scope }),
      ["POST " + inspect]: () => {
        if (phase === "opening") return { body: inspection }
        if (phase === "offline") return { status: 503 }
        if (change === "denied") return { status: 403 }
        return { body: { ...envelope, data: [{
          ...view,
          ticket: change === "ticket" ? { ...ticket, record_revision: 7 } : ticket,
          requests: [change === "prompt" ? { ...request, prompt_revision: 3 } : request],
        }] } }
      },
    })
    phase = "offline"
    await interrupted(app)
    phase = "retry"
    await press(app, confirm)
    await app.waitFor("id:work-error")
    expect(writes(app)).toEqual([])
    expect(app.count(field) + app.count(confirm) + app.count(unknown)).toBe(0)
  })
}

test("a failed check permits a different answer, or cancellation without storing it for another visit", async () => {
  let offline = false
  const app = await edit(false, { [manifest]: () => offline ? { status: 503 } : { body: project } })
  offline = true
  await interrupted(app)
  await press(app, "id:cancel")
  await press(app, "id:work-answer-" + request.id)
  await app.waitFor(field)
  expect(app.value(field)).toBe("")
  expect(app.shows(readFailed)).toBe(false)
  await app.type(field, input)
  await interrupted(app)
  offline = false
  await app.clear(field)
  await app.type(field, "Edited")
  await press(app, confirm)
  await app.waitFor("text:已提交，请刷新查看结果。")
  expect(writes(app).map(r => JSON.parse(r.body!).decision.answer)).toEqual(["Edited"])
})

test("losing precise responses retires the editor even when inspection is offline", async () => {
  let retired = false
  const app = await edit(false, {
    [work + "scope"]: () => ({ body: retired ? {
      ...scope, capabilities: { ...scope.capabilities, precise_request_response_v1: false },
    } : scope }),
    ["POST " + inspect]: () => retired ? { status: 503 } : { body: inspection },
  })
  retired = true
  await press(app, confirm)
  await app.waitUntil(() => app.shows("id:work-error") || app.shows(readFailed))
  expect(writes(app)).toEqual([])
  expect(app.count(field) + app.count(confirm) + app.count(unknown)).toBe(0)
  expect(app.requests().filter(r => r.url === inspect).length).toBe(1)
})

for (const stage of ["inspect", "respond"]) {
  for (const navigation of ["settings", "inspector", "escape"]) {
    test("an active Ticket submission retains its dialog · " + [stage, navigation].join(" "), async () => {
      let release!: () => void, armed = false, waiting = false
      const hold = new Promise<void>(resolve => { release = resolve })
      const interrupt = async () => {
        waiting = true
        await hold
        return { status: 503 }
      }
      const app = await edit(false, {
        ["POST " + inspect]: () => armed && stage === "inspect" ? interrupt() : { body: inspection },
        ["POST " + respond]: interrupt,
      })
      armed = true
      const expected = stage === "inspect" ? 0 : 1
      try {
        await press(app, confirm)
        await app.waitUntil(() => waiting)
        if (navigation === "inspector") {
          // The modal backdrop receives a click at the inspector's location.
          const icon = app.layout("id:inspector")!, overlay = app.layout("id:dismiss")!
          await app.press("id:dismiss", { position: {
            x: icon.x - overlay.x + icon.width / 2, y: icon.y - overlay.y + icon.height / 2,
          } })
        } else await app.keyboard.press(navigation === "settings" ? "mod+," : "escape")
        expect(app.count("id:settings-back")).toBe(0)
        expect(app.value(field)).toBe(input)
        expect(app.enabled(field) || app.enabled(confirm)).toBe(false)
        expect(app.enabled("id:cancel") || app.enabled("id:close-dialog")).toBe(false)
        expect(writes(app).length).toBe(expected)
      } finally { release() }
      await app.waitFor(expected ? unknown : readFailed)
      if (expected) expect(app.count(field)).toBe(0)
      else {
        await app.waitUntil(() => app.enabled(field) && app.enabled(confirm))
        expect(app.value(field)).toBe(input)
      }
      expect(writes(app).length).toBe(expected)
    })
  }
}

for (const stage of ["editing", "inspect", "respond"]) {
  for (const gap of ["resize", "offline"]) {
    test("a linked manager reply survives " + [gap, stage].join(" · "), async () => {
      let release!: () => void, interrupted = false, started = false, offline = false, reads = 0
      const hold = new Promise<void>(resolve => { release = resolve })
      const blocked = async () => {
        started = true
        await hold
        return { status: 503 }
      }
      const app = await edit(false, {
        [api + "sessions/" + manager]: () => {
          reads++
          return offline ? { status: 503 } : { headers: { etag: '"3"' }, body: { session: goalSession(manager) } }
        },
        ["POST " + inspect]: () => interrupted && !started && stage === "inspect" ? blocked() : { body: inspection },
        ["POST " + respond]: blocked,
      }, "./ProjectGoalRefreshFixture.tsx")
      try {
        interrupted = true
        if (stage !== "editing") {
          await press(app, confirm)
          await app.waitUntil(() => started)
        }
        if (gap === "resize") {
          await app.setViewport(730, 750)
          expect(app.value(field)).toBe(input)
          await app.setViewport(1180, 750)
        } else {
          offline = true
          const before = reads
          await app.keyboard.press("mod+j")
          await app.waitUntil(() => reads > before && !app.count("id:open-project-goals"))
          await app.waitUntil(() => !app.count(field))
        }
      } finally { release() }
      if (gap === "offline") {
        offline = false
        await app.keyboard.press("mod+j")
        if (stage !== "respond") await press(app, "id:work-answer-" + request.id)
      }
      if (stage === "respond") {
        await app.waitFor(gap === "offline" ? "id:work-uncertain-" + request.id : unknown)
        expect(app.count(field) + app.count("id:work-answer-" + request.id)).toBe(0)
      } else {
        await app.waitUntil(() => app.shows(field) && app.enabled(field))
        expect(app.value(field)).toBe(input)
        expect(app.shows(unknown)).toBe(false)
      }
      expect(writes(app).length).toBe(stage === "respond" ? 1 : 0)
    })
  }
}

for (const change of ["revoked", "removed", "binding", "prompt"]) {
  test("a recovered manager does not reuse an answer after a change of " + change, async () => {
    let offline = false, reads = 0, changed = false
    const app = await edit(false, {
      [api + "sessions/" + manager]: () => {
        reads++
        if (offline) return { status: change === "revoked" ? 403 : change === "removed" ? 404 : 503 }
        return { headers: { etag: '"3"' }, body: { session: goalSession(manager) } }
      },
      [work + "scope"]: () => ({ body: changed && change === "binding"
        ? { ...scope, binding: { ...binding, binding_revision: 7 } } : scope }),
      ["POST " + inspect]: () => ({ body: changed && change === "prompt"
        ? { ...envelope, data: [{ ...view, requests: [{ ...request, prompt: "New question" }] }] }
        : inspection }),
    }, "./ProjectGoalRefreshFixture.tsx")
    async function reconnect(replacement: boolean) {
      offline = true
      const before = reads
      await app.keyboard.press("mod+j")
      await app.waitUntil(() => reads > before && !app.count("id:open-project-goals") && !app.count(field))
      offline = false
      changed = replacement
      await app.keyboard.press("mod+j")
      await press(app, "id:work-answer-" + request.id)
      await app.waitFor(field)
      expect(app.value(field)).toBe("")
      expect(writes(app).length).toBe(0)
    }
    await reconnect(true)
    // Switching back cannot restore an answer held under an invalidated grant.
    if (change === "binding") await reconnect(false)
  })
}

const lostAccess = {
  scope: { ...scope, capabilities: { ...scope.capabilities, ticket_scope_v1: false } },
  unsupported: { ...scope, capabilities: {} },
  readonly: { ...scope, capabilities: undefined, mutation_enabled: false },
  unreadable: { ...scope, mutation_enabled: false, readable: false },
  unknown: { available: false, readable: false, mutation_enabled: false, availability: { kind: "unknown" } },
}
for (const change of Object.keys(lostAccess) as (keyof typeof lostAccess)[]) {
  test("manager reply after a failed capability check · " + change, async () => {
    let restricted = false
    const app = await edit(false, {
      [work + "scope"]: () => ({ body: restricted ? lostAccess[change] : scope }),
    })
    restricted = true
    await press(app, confirm)
    await app.waitFor("id:work-error")
    expect(app.count(field) + app.count(confirm) + app.count(unknown)).toBe(0)
    expect(app.requests().filter(r => r.url === inspect).length).toBe(1)
    restricted = false
    await press(app, "id:work-refresh")
    await press(app, "id:ticket-" + ticket.id)
    await press(app, "id:work-answer-" + request.id)
    await app.waitFor(field)
    expect(app.value(field)).toBe(change === "unknown" ? input : "")
    expect(writes(app)).toEqual([])
  })
}
