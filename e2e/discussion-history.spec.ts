import { expect, test, type Locator, type Page } from "@playwright/test"
import type { DiscussionBinding, DiscussionMessage } from "../src/services/discussions.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const PAGE_SIZE = 32
const roomA = { id: "history-room-a", title: "分页讨论 A" }
const roomB = { id: "history-room-b", title: "分页讨论 B" }
const member = { id: "reader", name: "Lin", role: "维护者" }
const writer = { id: "writer", name: "Ada", role: "记录" }
const channel = (page: Page) => page.locator("[data-discussion-channel]")
const earlier = (page: Page) => channel(page).getByRole("button", { name: "加载更早消息", exact: true })
const post = (page: Page, sequence: number) => channel(page).locator(`[data-discussion-message="${sequence}"]`)

async function openDiscussion(page: Page, room: typeof roomA) {
  const menu = page.getByRole("button", { name: "菜单", exact: true })
  if (await menu.isVisible()) await menu.click()
  await page.getByRole("button", { name: room.title, exact: true }).click()
  await expect(channel(page).getByRole("heading", { name: room.title, exact: true })).toBeVisible()
}

async function historyFixture(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], { sessionFeatures: ["agent_discussions_v1"] })
  const bindings = [roomA, roomB].map((room): DiscussionBinding => ({
    group_id: room.id, title: room.title, member, local_members: [], can_add_members: false, can_manage_members: false,
  }))
  const history = new Map<string, DiscussionMessage[]>(bindings.map(binding => [binding.group_id, []]))
  const reads: { room: string; after: number | null }[] = []
  const settledReads: typeof reads = []
  const onNextRead = new Map<string, () => Promise<number | undefined>>()
  const key = (room: typeof roomA, after: number) => `${room.id}:${after}`
  const append = (room: typeof roomA, count: number) => {
    const messages = history.get(room.id)!
    for (let index = 0; index < count; index++) {
      const sequence = messages.length + 1
      messages.push({ sequence, created_at: "2026-12-08T12:00:00Z", author: writer, kind: "agent",
        post: { operation_id: `${room.id}-${sequence}`, text: `${room.title} · 消息 ${sequence}`, mention: null } })
    }
  }
  append(roomA, 120)
  append(roomB, 3)
  await page.route(/\/api\/v1\/discussions(?:[/?]|$)/, async route => {
    const url = new URL(route.request().url())
    if (url.pathname === "/api/v1/discussions") return route.fulfill({ json: bindings })
    const binding = bindings.find(item => url.pathname === "/api/v1/discussions/" + item.group_id)
    if (!binding || route.request().method() !== "GET") return route.abort()
    const after = url.searchParams.has("after") ? Number(url.searchParams.get("after")) : null
    const read = { room: binding.group_id, after }
    reads.push(read)
    const messages = history.get(binding.group_id)!
    const response = {
      group_id: binding.group_id, title: binding.title, members: [member, writer], last_sequence: messages.length,
      messages: after === null ? messages.slice(-PAGE_SIZE) : messages.slice(after, after + PAGE_SIZE),
    }
    const controlKey = `${binding.group_id}:${after}`
    const control = onNextRead.get(controlKey)
    onNextRead.delete(controlKey)
    const status = await control?.()
    try {
      await route.fulfill(status ? { status, json: { error: "temporary discussion read failure" } } : { json: response })
    } finally {
      settledReads.push(read)
    }
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("heading", { name: "All-surface acceptance" })).toBeVisible()
  return {
    reads, settledReads, append, observation,
    failNext(room: typeof roomA, after: number) { onNextRead.set(key(room, after), async () => 503) },
    holdNext(room: typeof roomA, after: number) {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      onNextRead.set(key(room, after), async () => { await gate; return undefined })
      return release
    },
  }
}

test("opens and reopens at the latest discussion window and catches up only from its tail", async ({ page }) => {
  const fixture = await historyFixture(page)
  const entryReads = (offset: number) => fixture.reads.slice(offset)
    .filter(read => read.room === roomA.id && (read.after === null || read.after < 120)).map(read => read.after)

  await openDiscussion(page, roomA)
  await expect(post(page, 120)).toBeInViewport()
  expect.soft(entryReads(0)).toEqual([null])

  await openDiscussion(page, roomB)
  await expect(post(page, 3)).toBeInViewport()
  const reopening = fixture.reads.length
  await openDiscussion(page, roomA)
  await expect(post(page, 120)).toBeInViewport()
  expect.soft(entryReads(reopening)).toEqual([null])

  const catchingUp = fixture.reads.length
  fixture.append(roomA, 35)
  await expect(post(page, 155)).toBeInViewport()
  await expect(post(page, 155)).toHaveCount(1)
  const cursors = fixture.reads.slice(catchingUp).filter(read => read.room === roomA.id).map(read => read.after)
  expect(cursors.slice(0, 2)).toEqual([120, 152])
  expect(cursors.every(cursor => cursor !== null && cursor >= 120)).toBe(true)
  expect(fixture.observation.pageErrors).toEqual([])
})

async function wheelToTop(page: Page, viewport: Locator) {
  await viewport.hover()
  await page.mouse.wheel(0, -15000)
  await expect.poll(() => viewport.evaluate(element => element.scrollTop)).toBeLessThanOrEqual(2)
}

async function scrollToTop(page: Page, viewport: Locator) {
  await wheelToTop(page, viewport)
  await expect(earlier(page)).toBeInViewport()
}

async function messageOffset(viewport: Locator, sequence: number): Promise<number | null> {
  return viewport.evaluate((element, sequence) => {
    const message = element.querySelector(`[data-discussion-message="${sequence}"] [data-history-reading-content]`)
    return message ? message.getBoundingClientRect().top - element.getBoundingClientRect().top : null
  }, sequence)
}

async function expectSameOffset(viewport: Locator, sequence: number, offset: number) {
  await expect.poll(() => viewport.evaluate(async (element, { sequence, offset }) => {
    let maximumDelta = 0
    let previousScrollTop = element.scrollTop
    // A single frame can match while the virtualizer is still correcting the position.
    for (let frame = 0; frame < 4; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const message = element.querySelector(`[data-discussion-message="${sequence}"] [data-history-reading-content]`)
      if (!message || Math.abs(element.scrollTop - previousScrollTop) > 1) return Number.POSITIVE_INFINITY
      const current = message.getBoundingClientRect().top - element.getBoundingClientRect().top
      maximumDelta = Math.max(maximumDelta, Math.abs(current - offset))
      previousScrollTop = element.scrollTop
    }
    return maximumDelta
  }, { sequence, offset })).toBeLessThan(3)
}

test("prepends earlier discussion pages with retry, settled reading position and independent live catch-up", async ({ page }) => {
  const fixture = await historyFixture(page)
  await openDiscussion(page, roomA)
  await expect(post(page, 120)).toBeInViewport()
  const viewport = channel(page).locator("[data-history-viewport]")
  const calls = (after: number) => fixture.reads.filter(r => r.room === roomA.id && r.after === after).length
  await scrollToTop(page, viewport)

  fixture.failNext(roomA, 56)
  await earlier(page).click()
  await expect(channel(page).getByRole("alert")).toHaveText("未能加载更早消息，请重试。")
  await expect(earlier(page)).toBeEnabled()
  const release = fixture.holdNext(roomA, 56)
  let firstOffset: number | null = null
  try {
    await earlier(page).click()
    await expect(channel(page).getByRole("button", { name: "正在加载更早消息…", exact: true })).toBeDisabled()
    await expect.poll(() => calls(56)).toBe(2)
    fixture.append(roomA, 1)
    await expect.poll(() => calls(121), { timeout: 9000 }).toBeGreaterThan(0)
    firstOffset = await messageOffset(viewport, 89)
    expect(firstOffset).not.toBeNull()
  } finally {
    release()
  }
  await expect(earlier(page)).toBeEnabled()
  await expectSameOffset(viewport, 89, firstOffset!)

  await viewport.hover()
  await page.mouse.wheel(0, 18000)
  await expect(post(page, 121)).toBeInViewport()
  await expect(post(page, 121)).toHaveCount(1)

  for (const [first, after] of [[57, 24], [25, 0]] as const) {
    await scrollToTop(page, viewport)
    const offset = await messageOffset(viewport, first)
    expect(offset).not.toBeNull()
    await earlier(page).click()
    await expect.poll(() => calls(after)).toBe(1)
    if (after === 0) await expect(earlier(page)).toHaveCount(0)
    else await expect(earlier(page)).toBeEnabled()
    await expectSameOffset(viewport, first, offset!)
    await expect(post(page, first)).toHaveCount(1)
  }
  await wheelToTop(page, viewport)
  await expect(post(page, 1)).toBeInViewport()
  await expect(post(page, 1)).toHaveCount(1)
  expect(fixture.observation.pageErrors).toEqual([])
})

test("keeps a delayed earlier response in its original discussion when the reader switches rooms", async ({ page }) => {
  const fixture = await historyFixture(page)
  await openDiscussion(page, roomA)
  await expect(post(page, 120)).toBeInViewport()
  const release = fixture.holdNext(roomA, 56)
  try {
    await scrollToTop(page, channel(page).locator("[data-history-viewport]"))
    await earlier(page).click()
    await expect.poll(() => fixture.reads.some(r => r.room === roomA.id && r.after === 56)).toBe(true)
    await openDiscussion(page, roomB)
    await expect(post(page, 3)).toHaveText(/分页讨论 B/)
  } finally {
    release()
  }
  await expect.poll(() => fixture.settledReads.some(r => r.room === roomA.id && r.after === 56)).toBe(true)
  await expect(post(page, 3)).toHaveText(/分页讨论 B/)
  await expect(channel(page).getByText(/分页讨论 A · 消息/)).toHaveCount(0)
  await expect(earlier(page)).toHaveCount(0)
  const reopening = fixture.reads.length
  await openDiscussion(page, roomA)
  await expect(post(page, 120)).toBeInViewport()
  expect(fixture.reads.slice(reopening).filter(r => r.room === roomA.id && (r.after === null || r.after < 120))
    .map(r => r.after)).toEqual([null])
  expect(fixture.observation.pageErrors).toEqual([])
})

test("discussion navigation leaves chat tools and dock width with their original session", async ({ page }, info) => {
  const { observation } = await historyFixture(page)
  const panel = page.locator("#right-workbench")
  const desktop = info.project.name === "desktop-chromium"
  let width = 0
  if (desktop) {
    await page.getByRole("button", { name: "打开侧边面板" }).click()
    await panel.getByRole("button", { name: "打开工作面板标签页" }).click()
    await page.getByRole("menuitem", { name: "检查器", exact: true }).click()
    await page.getByRole("separator", { name: "调整工作面板宽度" }).press("ArrowLeft")
    width = (await panel.boundingBox())!.width
    await panel.getByRole("button", { name: "最大化工作面板" }).click()
    await expect(panel).toHaveAttribute("aria-modal", "true")
    await page.keyboard.press("Escape")
    await expect(panel).not.toHaveAttribute("aria-modal", "true")
  }
  await openDiscussion(page, roomA)
  await openDiscussion(page, roomB)
  await expect(panel).toBeHidden()
  await expect.poll(() => page.locator("#workbench-panel").evaluate(element => element.clientWidth)).toBe(0)
  const menu = channel(page).getByRole("button", { name: "菜单", exact: true })
  if (await menu.isVisible()) {
    await menu.click()
    await page.getByRole("button", { name: roomA.title, exact: true }).press("Escape")
    await expect(menu).toBeFocused()
    await menu.click()
  }
  await page.getByRole("button", { name: "All-surface acceptance", exact: true }).click()
  await expect(channel(page)).toHaveCount(0)
  if (desktop) {
    await expect(panel.getByRole("tab", { name: "检查器" })).toHaveAttribute("aria-selected", "true")
    await expect.poll(async () => (await panel.boundingBox())!.width).toBeCloseTo(width, 0)
  } else await expect(panel).toBeHidden()
  expect(observation.pageErrors).toEqual([])
})
