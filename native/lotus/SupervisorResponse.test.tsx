import { expect, test, type App } from "nsh/test"
import { envelope, inspection, overview, request, row, scope, start, ticket, view, work } from "./ProjectParityNetwork"

const inspect = "POST " + work + "inspect"
const respond = "POST " + work + "requests/respond"
const confirm = "id:confirm", field = "id:work-answer"
const input = "  Original answer  "
const failed = "text:读取失败，请检查 Bamboo 连接后重试。"
const unknown = "text:操作结果未确认，请先刷新核对。"
const writes = (app: App) => app.requests().filter(r => r.url === work + "requests/respond" || r.url === work + "update")

async function press(app: App, id: string) {
  await app.waitUntil(() => app.shows(id) && app.enabled(id))
  await app.press(id)
}

async function answer(app: App) {
  await app.press("id:global")
  await press(app, "id:work-answer-r")
  await app.type(field, input)
}

function outage() {
  let started = false, release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  return {
    started: () => started,
    release,
    async fail() {
      started = true
      await hold
      return { status: 503 }
    },
  }
}

async function waiting(app: App, pending: ReturnType<typeof outage>, count: number) {
  try {
    await press(app, confirm)
    await app.waitUntil(pending.started)
    expect(app.count("id:modal")).toBe(1)
    for (const id of [confirm, "id:close-dialog", "id:cancel"]) expect(app.enabled(id)).toBe(false)
    for (const id of [field, "id:global-reason"]) if (app.shows(id)) expect(app.enabled(id)).toBe(false)
    await app.keyboard.press("enter")
    await app.keyboard.press("escape")
    expect(app.count("id:modal")).toBe(1)
    expect(writes(app).length).toBe(count)
  } finally {
    pending.release()
  }
}

test("Supervisor keeps a reply through failed inspection and rechecks the exact question", async () => {
  const read = outage()
  let armed = false
  const app = await start({
    [inspect]: () => !armed ? { body: inspection } : !read.started() ? read.fail() :
      { body: { ...envelope, data: [{ ...view, requests: [{ ...request, prompt_revision: 2 }] }] } },
  })
  await answer(app)
  armed = true
  await waiting(app, read, 0)
  await app.waitFor(failed)
  expect(app.value(field)).toBe(input)
  expect(app.count(unknown)).toBe(0)
  await press(app, confirm)
  await app.waitFor("id:supervisor-work-error")
  expect(app.count(field) + app.count(unknown)).toBe(0)
  expect(writes(app)).toEqual([])
})

test("Supervisor retries an uncertain send only with the original answer and ID after a failed recheck", async () => {
  const send = outage(), read = outage()
  let rechecking = false
  const app = await start({
    [inspect]: () => rechecking && !read.started() ? read.fail() : { body: inspection },
    [respond]: r => !send.started() ? send.fail() : { body: {
      operation_id: JSON.parse(r.body!).operation_id, principal: "user:owner", committed_seq: 5,
    } },
  })
  await answer(app)
  await waiting(app, send, 1)
  await app.waitFor(unknown)
  expect(app.count(field)).toBe(0)
  await press(app, "id:supervisor-work")
  await press(app, "id:work-retry-r")
  rechecking = true
  await waiting(app, read, 1)
  await app.waitFor(failed)
  expect(app.texts()).toContain(input.trim())
  expect(app.count("id:work-retry-answer")).toBe(1)
  expect(app.count(field) + app.count("id:work-answer-r")).toBe(0)
  await press(app, confirm)
  await app.waitFor("id:supervisor-receipt")
  const sent = writes(app)
  expect(sent.length).toBe(2)
  expect(sent[1].body).toBe(sent[0].body)
})

test("a Supervisor approval stays in confirmation through inspection and cannot submit a changed fingerprint", async () => {
  const read = outage()
  let armed = false
  const app = await start({
    [inspect]: () => armed && !read.started() ? read.fail() : { body: { ...envelope, data: [{ ...view, requests: [{
      ...request, kind: { kind: "approval", fingerprint: armed ? "changed" : "initial", action: {
        kind: "write", risk: "high", target: "sample.txt", data_hash: "local", permissions: [],
      } },
    }] }] } },
  })
  await app.press("id:global")
  await press(app, "id:work-approve-r")
  armed = true
  await waiting(app, read, 0)
  await app.waitFor(failed)
  await press(app, confirm)
  await app.waitFor("id:supervisor-work-error")
  expect(app.count(confirm) + app.count(unknown)).toBe(0)
  expect(writes(app)).toEqual([])
})

test("a revision request preserves its reason before sending and distinguishes a lost receipt", async () => {
  const read = outage(), send = outage()
  let armed = false
  const delivery = {
    ...view, ticket: { ...ticket, state: "submitted", current_submission: "sub" }, requests: [],
    sections: ["controls", "submissions"],
    controls: { accept_requires_stopped_assignment: true, submission_id: "sub", assignment_id: "a", process_stopped: true },
    submissions: [{
      id: "sub", assignment_id: "a", work_id: "w", generation: 0, contract_revision: 1, stale: false,
      artifacts: [], evidence: ["done"], effects: { build: { state: "succeeded" } },
    }],
  }
  const grant = {
    target_kind: "ticket", target_id: "w", action: "reject", allowed: true,
    display: "退回", responsible: "user", reason: null, revision: 2,
  }
  const app = await start({
    [work + "scope"]: { body: { ...scope, overview: { ...envelope, data: {
      ...overview, open_questions: 0, needs_acceptance: 1,
    } } } },
    ["POST " + work + "search"]: { body: { ...envelope, data: [{ ...row, state: "submitted" }] } },
    [inspect]: () => armed && !read.started() ? read.fail() :
      { body: { ...envelope, data: [delivery], scoped_actions_v2: { w: [grant] } } },
    ["POST " + work + "update"]: send.fail,
  })
  await app.press("id:global")
  await press(app, "id:global-reject-w")
  await app.type("id:global-reason", "Check build")
  armed = true
  await waiting(app, read, 0)
  await app.waitFor(failed)
  expect(app.value("id:global-reason")).toBe("Check build")
  await waiting(app, send, 1)
  await app.waitFor(unknown)
  expect(app.count("id:global-reason") + app.count(confirm)).toBe(0)
  expect(writes(app).length).toBe(1)
  expect(JSON.parse(writes(app)[0].body!).operations[0]).toEqual({
    op: "reject", work_id: "w", submission_id: "sub", reason: "Check build",
  })
})
