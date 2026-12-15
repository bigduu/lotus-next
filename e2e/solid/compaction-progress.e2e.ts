import { expect, test, type Page, type TestInfo } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

const id = "all-surface-session"
const endpoint = "**/api/v1/sessions/" + id + "/compact"
const active = { id: "active-2", strategy: "summary", phase: "summarizing", part: 2, total: 4, elapsed_ms: 38000 }
const old = { id: "old-1", strategy: "summary" }
const current = { id: "active-2", strategy: "summary" }
const progress = (page: Page) => page.getByTestId("context-compression-notice")
const editor = (page: Page) => page.getByRole("textbox", { name: "消息", exact: true }).first()
const next = async (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")))

async function setup(page: Page, baseURL: string | undefined) {
  const entry = new URL("/", baseURL)
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
    localStorage.setItem("lotus_next_last_session", id)
  }, id)
  await installArtifactRuntime(page, { ...standaloneScenario, origin: entry.origin, entryUrl: entry.href }, [], {
    serveStaticFromLocalServer: true,
    sessionFeatures: ["session_compaction_status"],
  })
  return async () => {
    await page.goto(entry.href)
    await expect(editor(page)).toBeVisible()
  }
}

async function record(page: Page, info: TestInfo, label: string) {
  const node = progress(page)
  const loader = node.locator(".lucide-loader-circle")
  await expect(node).toBeVisible()
  await expect(page.locator(".composer-delivery .lucide-loader-circle")).toHaveCount(0)
  await expect.poll(() => node.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  if (label === "running" || label === "offline") {
    await expect(loader).toHaveCSS("animation-name", "spin")
  } else if (label === "reduced") {
    await expect(loader).toHaveCSS("animation-name", "none")
  } else if (label === "reopened") {
    await expect(loader).toHaveCount(1)
  } else {
    await expect(loader).toHaveCount(0)
  }
  await page.screenshot({ path: info.outputPath(label + ".png") })
}

test("progress, motion, interrupted reads, saved before POST response", async ({ page, baseURL }, info) => {
  const open = await setup(page, baseURL)
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  let phase: "none" | "running" | "offline" | "saved" = "none"
  await page.route(endpoint, async (route) => {
    if (route.request().method() === "POST") {
      await wait
      return route.fulfill({
        json: {
          session_id: id,
          status: "compacted",
          compaction_id: current.id,
          strategy: "summary",
          usage_before_percent: 72,
          usage_after_percent: 20,
          token_usage: {
            total_tokens: 20000,
            max_context_tokens: 100000,
            system_tokens: 1000,
            summary_tokens: 500,
            window_tokens: 18500,
            budget_limit: 95000,
            truncation_occurred: false,
            segments_removed: 0,
          },
        },
      })
    }
    if (phase === "offline") return route.fulfill({ status: 503, json: { error: "busy" } })
    return route.fulfill({
      json: {
        session_id: id,
        configured_strategy: "summary",
        active: phase === "running" ? { ...active, reused_parts: 1 } : null,
        applied: phase === "saved" ? current : old,
      },
    })
  })
  await open()
  const n = progress(page)
  await expect(n).toContainText("上次压缩")
  await editor(page).fill("/compact")
  await editor(page).press("Enter")
  await expect(editor(page)).toHaveAttribute("aria-busy", "true")
  phase = "running"
  await next(page)
  await expect(n).toContainText("2/4")
  await expect(n).toContainText("已复用 1 段摘要")
  await record(page, info, "running")
  await page.emulateMedia({ reducedMotion: "reduce" })
  await record(page, info, "reduced")
  await page.emulateMedia({ reducedMotion: "no-preference" })
  phase = "offline"
  await next(page)
  await expect(n).toContainText("进度暂时不可用")
  await record(page, info, "offline")
  phase = "saved"
  await next(page)
  await expect(n).toContainText("压缩结果已保存")
  await expect(n).not.toContainText("已复用")
  await record(page, info, "saved-before-ack")
  release()
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  await expect(n).toContainText("上次压缩")
  await record(page, info, "saved")
})

test("reloaded foreground attempt blocks a duplicate command and releases on idle", async ({
  page,
  baseURL,
}, info) => {
  const open = await setup(page, baseURL)
  let running = true,
    posts = 0
  await page.route(endpoint, (route) => {
    if (route.request().method() === "POST") {
      posts++
      return route.fulfill({
        status: 409,
        json: { error: { message: "Wait for the current Session operation before compressing" } },
      })
    }
    return route.fulfill({
      json: {
        session_id: id,
        configured_strategy: "retrieval_window",
        active: running ? active : null,
        applied: old,
      },
    })
  })
  await open()
  const n = progress(page)
  await expect(n).toContainText("2/4")
  await editor(page).fill("/compact")
  await editor(page).press("Enter")
  await expect(editor(page)).toHaveAttribute("aria-busy", "true")
  await record(page, info, "reopened")
  expect(posts).toBe(0)
  running = false
  await next(page)
  await expect(n).toContainText("上次压缩")
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  expect(posts).toBe(0)
})

test("saved retrieval choice plus 422 on a previously summarized session", async ({ page, baseURL }, info) => {
  const open = await setup(page, baseURL)
  await page.route(endpoint, (route) => {
    if (route.request().method() === "POST")
      return route.fulfill({
        status: 422,
        json: {
          error: {
            message:
              "Could not compress the Session: Budget error: Retrieval-window cannot archive a Session that already has a conversation summary",
            type: "api_error",
          },
        },
      })
    return route.fulfill({
      json: { session_id: id, configured_strategy: "retrieval_window", active: null, applied: old },
    })
  })
  await open()
  await expect(progress(page)).toContainText("当前设置为原文检索窗口")
  await editor(page).fill("/compact")
  await editor(page).press("Enter")
  await expect(page.getByRole("alert").first()).toBeVisible()
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  await expect(page.getByRole("alert").first()).toContainText("请切回原摘要策略")
  await expect(page.getByRole("alert").first()).not.toContainText("Budget error")
  await record(page, info, "rejected")
})

test("cancel targets the recovered manual attempt and awaits idle readback", async ({ page, baseURL }) => {
  const open = await setup(page, baseURL)
  let running = true,
    cancels = 0
  await page.route(endpoint, (route) =>
    route.fulfill({
      json: {
        session_id: id,
        configured_strategy: "retrieval_window",
        active: running ? { ...active, cancellable: true } : null,
        applied: old,
        last_attempt: running ? null : { id: active.id, outcome: "cancelled" },
      },
    }),
  )
  await page.route(endpoint + "/active-2/cancel", (route) => {
    expect(route.request().method()).toBe("POST")
    cancels++
    return route.fulfill({ status: 202, json: { status: "cancelling" } })
  })
  await open()
  const button = page.getByRole("button", { name: "取消压缩", exact: true })
  await record(page, test.info(), "reopened")
  await button.click()
  await expect.poll(() => cancels).toBe(1)
  await expect(button).toBeDisabled()
  await expect(progress(page)).toContainText("正在取消")
  running = false
  await next(page)
  await expect(button).toHaveCount(0)
  await expect(progress(page)).toContainText("取消")
  await expect(progress(page)).not.toContainText("上次压缩")
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
})

test("background progress stays readable while regular input remains available", async ({ page, baseURL }) => {
  const open = await setup(page, baseURL)
  await page.route(endpoint, (route) =>
    route.fulfill({
      json: {
        session_id: id,
        configured_strategy: "message_summary",
        active: { ...active, strategy: "message_summary", background: true },
        applied: null,
      },
    }),
  )
  await open()
  await expect(progress(page)).toContainText("可继续聊天")
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  await expect(page.getByRole("button", { name: "取消压缩", exact: true })).toHaveCount(0)
})

for (const [code, explanation] of [
  ["context_summary_target", "仍超出压缩目标"],
  ["context_summary_reasoning_unsupported", "请将“任务摘要”的推理强度改为“自动”或模型支持的档位"],
] as const) {
  test("a rejected " + code + " explains why and keeps the command for retry", async ({ page, baseURL }) => {
    const open = await setup(page, baseURL)
    await page.route(endpoint, (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 422,
            json: { error: { code, message: "private output" } },
          })
        : route.fulfill({
            json: { session_id: id, configured_strategy: "message_summary", active: null, applied: null },
          }),
    )
    await open()
    await editor(page).fill("/compact")
    await editor(page).press("Enter")
    const alert = page.getByRole("alert").first()
    await expect(alert).toContainText(explanation)
    await expect(alert).not.toContainText("private output")
    await expect(editor(page)).toHaveAttribute("aria-busy", "false")
    expect(
      await editor(page).evaluate((e) => (e instanceof HTMLTextAreaElement ? e.value : e.textContent)),
    ).toContain("/compact")
  })
}

test("a switch waits for the exact cancellation and retries once without sending or erasing a draft", async ({
  page,
  baseURL,
}, info) => {
  const open = await setup(page, baseURL)
  let running = true
  let configured = "message_summary"
  let posts = 0
  let cancels = 0
  await page.route(endpoint, (route) => {
    if (route.request().method() === "POST") {
      posts++
      expect(running).toBe(false)
      expect(configured).toBe("retrieval_window")
      return route.fulfill({ json: { session_id: id, status: "unchanged" } })
    }
    return route.fulfill({
      json: {
        session_id: id,
        configured_strategy: configured,
        active: running ? { ...active, cancellable: true } : null,
        applied: old,
        last_attempt: running || posts ? null : { id: active.id, outcome: "cancelled" },
      },
    })
  })
  await page.route(endpoint + "/active-2/cancel", (route) => {
    cancels++
    return route.fulfill({ status: 202, json: { status: "cancelling" } })
  })
  await open()
  const change = page.getByRole("button", { name: "切换并重试", exact: true })
  await expect(change).toBeVisible()
  await editor(page).fill("unsent draft")
  await expect.poll(() => progress(page).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await page.screenshot({ path: info.outputPath("switch.png") })
  await change.click()
  await expect.poll(() => cancels).toBe(1)
  await expect(change).toBeDisabled()
  configured = "retrieval_window"
  await next(page)
  await expect(progress(page)).toContainText("当前设置为原文检索窗口")
  expect(posts).toBe(0)
  // A draft attachment keeps manual compaction unavailable after cancellation.
  await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
    name: "fixture.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9EoAAAAASUVORK5CYII=", "base64"),
  })
  const remove = page.getByRole("button", { name: "移除图片", exact: true })
  await expect(remove).toBeVisible()
  running = false
  await next(page)
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  expect(posts).toBe(0)
  await remove.click()
  await expect.poll(() => posts).toBe(1)
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  await next(page)
  await expect(page.getByText(/当前没有符合条件的内容可压缩/)).toBeVisible()
  expect(
    await editor(page).evaluate((e) => (e instanceof HTMLTextAreaElement ? e.value : e.textContent)),
  ).toContain("unsent draft")
  expect(posts).toBe(1)
  expect(cancels).toBe(1)
})

test("a different attempt's cancellation cannot restart this session", async ({ page, baseURL }) => {
  const open = await setup(page, baseURL)
  let running = true
  let posts = 0
  await page.route(endpoint, (route) => {
    if (route.request().method() === "POST") posts++
    return route.fulfill({
      json: {
        session_id: id,
        configured_strategy: "retrieval_window",
        active: running ? { ...active, cancellable: true } : null,
        applied: old,
        last_attempt: running ? null : { id: "other-attempt", outcome: "cancelled" },
      },
    })
  })
  await page.route(endpoint + "/active-2/cancel", (route) => {
    running = false
    return route.fulfill({ status: 202, json: { status: "cancelling" } })
  })
  await open()
  await page.getByRole("button", { name: "切换并重试", exact: true }).click()
  await expect.poll(() => running).toBe(false)
  await next(page)
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  await expect(progress(page)).toContainText("已取消")
  expect(posts).toBe(0)
})

test("switch from a local manual command waits for both cancellation readback and the original POST", async ({
  page,
  baseURL,
}) => {
  const open = await setup(page, baseURL)
  let release!: () => void
  const original = new Promise<void>((resolve) => {
    release = resolve
  })
  let phase: "idle" | "busy" | "cancelled" | "retried" = "idle"
  let requests = 0
  let cancellations = 0
  let cancelledReads = 0
  await page.route(endpoint, async (route) => {
    if (route.request().method() === "POST") {
      requests++
      if (requests === 1) {
        phase = "busy"
        await original
        return route.fulfill({
          status: 409,
          json: { error: { code: "context_compaction_cancelled", message: "cancelled" } },
        })
      }
      expect(phase).toBe("cancelled")
      phase = "retried"
      return route.fulfill({ json: { session_id: id, status: "unchanged" } })
    }
    if (phase === "cancelled") cancelledReads++
    return route.fulfill({
      json: {
        session_id: id,
        configured_strategy: "retrieval_window",
        active: phase === "busy" ? { ...active, cancellable: true } : null,
        applied: old,
        last_attempt: phase === "cancelled" ? { id: active.id, outcome: "cancelled" } : null,
      },
    })
  })
  await page.route(endpoint + "/active-2/cancel", (route) => {
    cancellations++
    phase = "cancelled"
    return route.fulfill({ status: 202, json: { status: "cancelling" } })
  })
  await open()
  await editor(page).fill("/compact")
  await editor(page).press("Enter")
  try {
    await expect.poll(() => requests).toBe(1)
    await next(page)
    await page.getByRole("button", { name: "切换并重试", exact: true }).click()
    await expect.poll(() => cancellations).toBe(1)
    await next(page)
    await expect.poll(() => cancelledReads).toBeGreaterThan(0)
    await expect(editor(page)).toHaveAttribute("aria-busy", "true")
    expect(requests).toBe(1)
  } finally {
    release()
  }
  await expect.poll(() => requests).toBe(2)
  await expect(editor(page)).toHaveAttribute("aria-busy", "false")
  await expect(page.getByText(/当前没有符合条件的内容可压缩/)).toBeVisible()
  expect(cancellations).toBe(1)
  expect(requests).toBe(2)
})
