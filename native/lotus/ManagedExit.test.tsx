import { expect, test, type App } from "nsh/test"
import { api, composerApp, knownImageRoute, supervisor, supervisorRoutes } from "./composerHarness"
import { createExitReview, type ExitReview } from "./DesktopExit"
import { scope } from "./ProjectParityNetwork"

const retry = "id:supervisor-retry", input = "id:message-input", saved = "id:supervisor-saved"
const draft = "private draft stays here"
const warning = "本地连接已中断。退出会清除只保存在内存中的内容。请先重新连接，核对草稿和发送结果。"
const ready = (app: App, id: string) => app.waitUntil(() => app.shows(id) && app.enabled(id))
const attempts = (app: App) => app.requests().filter(r => r.method === "POST" && r.url.endsWith("/chat"))

async function openManaged(first: "held" | "accepted" | "unknown" = "accepted") {
  let count = 0
  const app = await composerApp(supervisor, {
    ...supervisorRoutes(true, scope), ...knownImageRoute,
    ["POST " + api + "chat"]: request => {
      if (++count === 1 && first !== "accepted")
        return { status: 503, headers: first === "held" ? { "x-hold": "yes" } : undefined }
      return { body: { session_id: supervisor, message_id: JSON.parse(request.body!).message_id, ingress_seq: 2, status: "accepted" } }
    },
  }, { "lotus.preferences.v1": JSON.stringify({ locale: "zh-CN", completion: false }) },
  "./SupervisorSendFixture.tsx", "a7".repeat(16))
  await app.waitFor("text:Supervisor")
  await ready(app, input)
  return app
}

async function send(app: App) {
  await app.type(input, draft)
  await ready(app, "id:send")
  await app.press("id:send")
}

async function reviewExit(app: App) {
  await app.press("id:quit")
  await app.waitUntil(() => app.shows("id:modal") || app.shows("text:exited"))
  expect(app.shows("text:exited")).toBe(false)
  await ready(app, "id:confirm")
  expect(app.texts()).toContain(warning)
  expect(app.texts().some(text => text.includes(draft) || text.includes("工单消息"))).toBe(false)
}

for (const kind of ["empty", "draft", "accepted", "unknown", "held"] as const) {
  test("an interrupted local profile always gives the same quit warning · " + kind, async () => {
    const pending = kind === "unknown" || kind === "held"
    const app = await openManaged(pending ? kind : "accepted")
    if (kind === "held") {
      await app.press("id:peer")
      await app.waitFor("text:split pane")
      await ready(app, input)
    }
    if (kind === "draft") await app.type(input, draft)
    if (pending || kind === "accepted") {
      await send(app)
      if (kind === "held") {
        await app.waitFor("text:held")
        await app.press("id:peer")
        await app.waitFor("text:main pane")
      } else if (pending) await ready(app, retry)
      else await app.waitFor(saved)
    }
    await app.press(kind === "held" ? "id:host-primary" : "id:host")
    await app.waitFor("text:Reconnect")
    await reviewExit(app)
    await app.keyboard.press("escape")
    await app.waitUntil(() => !app.shows("id:modal"))
    if (kind === "held") {
      await app.press("id:release")
      await app.waitFor("text:released")
    }
    if (kind === "draft") {
      await reviewExit(app)
      await app.press("id:confirm")
      await app.waitFor("text:exited")
      expect(attempts(app).length).toBe(0)
      return
    }
    await app.press("id:host")
    await app.waitFor("text:Supervisor")
    await ready(app, input)
    if (pending) {
      await ready(app, retry)
      expect(attempts(app).length).toBe(1)
      await app.press(retry)
      await app.waitFor(saved)
      expect(attempts(app)[1].body).toBe(attempts(app)[0].body)
    }
    await app.press("id:quit")
    await app.waitFor("text:exited")
    expect(app.shows("id:modal")).toBe(false)
    expect(attempts(app).length).toBe(pending ? 2 : kind === "accepted" ? 1 : 0)
  }, 20000)
}

test("an orderly stop after handoff review allows a normal quit", async () => {
  const app = await openManaged()
  await app.press("id:orderly-stop")
  await app.waitFor("text:Reconnect")
  await app.press("id:quit")
  await app.waitFor("text:exited")
  expect(app.shows("id:modal")).toBe(false)
})

test("a planned stop cannot excuse a later interruption on the same profile", async () => {
  const app = await openManaged()
  await app.press("id:orderly-stop")
  await app.waitFor("text:Reconnect")
  await app.press("id:host")
  await app.waitFor("text:Supervisor")
  await ready(app, input)
  await app.press("id:host")
  await app.waitFor("text:Reconnect")
  await reviewExit(app)
  await app.press("id:confirm")
  await app.waitFor("text:exited")
  expect(attempts(app).length).toBe(0)
})

test("quit checks after a flush cannot reuse consent across a new interruption or another send", () => {
  let work: string | undefined = "first"
  let visits = [Symbol()]
  let consent: ExitReview | undefined
  const review = createExitReview({
    work: { pending: () => work, stopCheck: () => { work = undefined } },
    interruptions: () => visits,
    drafts: () => [],
  })
  const proceed = (accepted: ExitReview) => { consent = accepted }
  expect(review.blocked()).toBe(true)
  expect(review.intercept(proceed)).toBe(true)
  expect(review.work() && review.interrupted()).toBe(true)
  review.confirm()
  expect(work).toBe(undefined)
  expect(review.intercept(proceed, consent)).toBe(false)
  visits = [Symbol()]
  expect(review.intercept(proceed, consent)).toBe(true)
  expect(review.work()).toBe(false)
  work = "second"
  review.confirm()
  expect(work).toBe("second")
  expect(review.intercept(proceed, consent)).toBe(true)
  review.confirm()
  visits = []
  expect(review.blocked()).toBe(false)
  expect(review.intercept(proceed, consent)).toBe(false)
})
