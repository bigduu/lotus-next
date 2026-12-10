import { expect, test, type Page, type WebSocketRoute } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const savedId = "all-surface-session"
const savedText = "The restored session has its own saved transcript"

function root(id: string, title: string) {
  const time = "2026-10-19T08:00:00Z"
  return {
    id, title, kind: "root", root_session_id: id, title_version: 1, parent_session_id: null,
    spawn_depth: 0, model: "fixture-model", created_at: time, updated_at: time,
    last_activity_at: time, message_count: 1, is_running: false, last_run_status: "completed",
  }
}

async function install(page: Page) {
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, savedId)
  return installArtifactRuntime(page, standaloneScenario, [
    { id: "saved-message", role: "user", content: savedText, created_at: "2026-10-19T08:00:00Z" },
  ])
}

test("startup reads roots once, restores the saved session and keeps feed and timer refreshes", async ({ page }) => {
  const observation = await install(page)
  await page.clock.install()
  await page.addInitScript(() => localStorage.setItem("lotus_account_feed_cursor_v1", "42"))
  let socket: WebSocketRoute | undefined
  let subscribed = false
  await page.routeWebSocket("**/v2/stream", ws => {
    socket = ws
    ws.onMessage(raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") ws.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }))
      if (frame.type === "subscribe" && frame.ch === "feed" && frame.since === 42) subscribed = true
    })
  })
  let providerRequested = false
  let releaseProvider!: () => void
  const gate = new Promise<void>(resolve => { releaseProvider = resolve })
  await page.route("**/api/v1/bamboo/settings/provider-instances", async route => {
    providerRequested = true
    await gate
    await route.fallback()
  })
  let rootReads = 0
  await page.route("**/api/v1/sessions?*", route => {
    if (new URL(route.request().url()).searchParams.get("kind") !== "root") return route.fallback()
    rootReads++
    const sessions = [root("other-root", "Another session"), root(savedId, "Saved session")]
    return route.fulfill({ json: { sessions, total: sessions.length, limit: 200, offset: 0 } })
  })
  try {
    await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
    await expect.poll(() => [providerRequested, rootReads]).toEqual([true, 1])
    expect(observation.apiUrls.some(url => new URL(url).pathname === "/api/v1/history/" + savedId)).toBe(false)
  } finally {
    releaseProvider()
  }
  await expect(page.getByText(savedText, { exact: true })).toBeVisible()
  expect(rootReads).toBe(1)
  await expect.poll(() => subscribed).toBe(true)
  socket!.send(JSON.stringify({ ch: "feed", seq: 0, control: { type: "feed_reset", from_seq: 42 } }))
  await expect.poll(() => rootReads).toBe(2)
  await page.clock.fastForward(15_001)
  await expect.poll(() => rootReads).toBe(3)
  await expect(page.getByText(savedText, { exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("a failed initial root read triggers prompt index recovery", async ({ page }) => {
  const observation = await install(page)
  let reads = 0
  await page.route("**/api/v1/sessions?*", route => {
    if (new URL(route.request().url()).searchParams.get("kind") !== "root") return route.fallback()
    if (++reads === 1) return route.fulfill({ status: 503, json: { error: "Transient startup read failure" } })
    return route.fallback()
  })
  await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
  await expect.poll(() => reads, { timeout: 5_000 }).toBe(2)
  await expect(page.getByText(savedText, { exact: true })).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("ordinary feed changes refresh once after the foreground restore", async ({ page }) => {
  const observation = await install(page)
  await page.clock.install()
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket("**/v2/stream", socket => {
    socket.onMessage(raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") socket.send(JSON.stringify({ type: "welcome" }))
      if (frame.type === "subscribe" && frame.ch === "feed") feed = socket
    })
  })
  let releaseRoot!: () => void
  const delayedRoot = new Promise<void>(resolve => { releaseRoot = resolve })
  let rootReads = 0
  await page.route("**/api/v1/sessions?*", async route => {
    if (new URL(route.request().url()).searchParams.get("kind") !== "root") return route.fallback()
    if (++rootReads === 1) await delayedRoot
    return route.fallback()
  })
  try {
    await page.goto(standaloneScenario.entryUrl, { waitUntil: "domcontentloaded" })
    await expect.poll(() => [Boolean(feed), rootReads]).toEqual([true, 1])
    const newId = "new-session-during-startup"
    feed!.send(JSON.stringify({ ch: "feed", seq: 1, event: {
      seq: 1, ts: "2026-10-19T08:00:00Z", session_id: newId,
      event: { type: "session_created", session_id: newId },
    } }))
    await expect.poll(() => page.evaluate(() => localStorage.getItem("lotus_account_feed_cursor_v1"))).toBe("1")
    await page.clock.fastForward(450)
    expect(rootReads).toBe(1)
  } finally {
    releaseRoot()
  }
  await expect(page.getByText(savedText, { exact: true })).toBeVisible()
  await expect.poll(() => rootReads).toBe(2)
  expect(observation.pageErrors).toEqual([])
})
