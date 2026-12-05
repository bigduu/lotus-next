import { expect, test, type Page } from "@playwright/test"
import { ticketSnapshot } from "../src/services/tickets/testFixtures.js"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const supervisor = "bamboo-default-supervisor"
const heading = "工作 Token 限额"
const routePattern = "**/api/v1/tickets/token-budget"

async function openWork(page: Page) {
  await page.goto(standaloneScenario.entryUrl)
  await page.locator('button[aria-controls="right-workbench"]').click()
  const workbench = page.locator("#right-workbench")
  await workbench.getByRole("button", { name: "打开工作面板标签页", exact: true }).click()
  await page.getByRole("menuitem", { name: "工作", exact: true }).click()
  const overview = workbench.getByTestId("ticket-work-overview")
  await expect(overview.getByTestId("ticket-work-A").getByText("报告A", { exact: true })).toBeVisible()
  const settings = overview.getByRole("button", { name: heading, exact: true })
  await expect(settings).toBeVisible()
  await settings.click()
  return page.getByRole("dialog", { name: heading, exact: true })
}

async function setup(page: Page) {
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", "zh-CN")
  }, supervisor)
  await installArtifactRuntime(page, standaloneScenario, [], { sessionId: supervisor })
  const { scope, snapshot, views } = ticketSnapshot()
  scope.binding.supervisor_session_id = supervisor
  scope.overview.data = { ticket_count: 1, work_count: 1, states: { blocked: 1 }, open_questions: 1, open_approvals: 0, needs_acceptance: 0 }
  await page.route("**/api/v1/tickets/scope", (route) => route.fulfill({ json: scope }))
  await page.route("**/api/v1/tickets/search", (route) => route.fulfill({ json: { ...scope.overview, data: [{ id: "A", kind: "work" }] } }))
  await page.route("**/api/v1/tickets/changes", (route) => route.fulfill({ json: { ...scope.overview, data: [] } }))
  await page.route("**/api/v1/tickets/inspect", (route) => route.fulfill({ json: { ...scope.overview, data: [views[0]] } }))
  return { scope, snapshot }
}

test("Work token limits recover from a stale revision and read back the confirmed policy", async ({ page }, testInfo) => {
  const { scope, snapshot } = await setup(page)
  let receipt = { revision: 4, committed_seq: 9, user_id: "host-owner", limits: { work_tokens: { A: 50 }, utc_day_tokens: 200, total_tokens: 500 } }
  let reads = 0
  const writes: unknown[] = []
  function status() {
    return {
      binding: scope.binding,
      observed: { ...snapshot, seq: Math.max(snapshot.seq, receipt.committed_seq) },
      configured: true, quotas_enforced: true, budget_revision: receipt.revision,
      current_configuration: receipt, requested_configuration: null,
      accounting: { total_charged: 35, daily_charged: 18, accounting_utc_day: 20_790,
        last_reservation_ms: 1_796_256_000_000, accounting_halted: false, work_charged: { A: 35 },
        reservations: { total: 6, pending_usage: 1, unknown_usage: 2, known_usage: 3, over_cap_usage: 0 } },
    }
  }
  await page.route(routePattern, (route) => {
    const request = route.request()
    if (request.method() === "GET") {
      reads++
      return route.fulfill({ json: status() })
    }
    expect(request.method()).toBe("PUT")
    writes.push(request.postDataJSON())
    if (writes.length === 1) {
      receipt = { ...receipt, revision: 5, committed_seq: 10, limits: { ...receipt.limits, utc_day_tokens: 350 } }
      return route.fulfill({ status: 409, json: { error: "idempotency_conflict" } })
    }
    if (writes.length === 3) {
      return route.fulfill({ status: 423, json: { error: { message: "resource_blocked: budget configuration audit is full" } } })
    }
    receipt = { ...receipt, revision: 6, committed_seq: 11, limits: { ...receipt.limits, utc_day_tokens: 420 } }
    return route.fulfill({ json: receipt })
  })

  const dialog = await openWork(page)
  const daily = dialog.getByLabel("每日限额（UTC）", { exact: true })
  const save = dialog.getByRole("button", { name: "保存限额", exact: true })
  const usage = dialog.getByTestId("work-token-budget-usage")
  await expect(daily).toHaveValue("200")
  await expect(usage.getByText("用量未知", { exact: true })).toBeVisible()
  await expect(usage.getByText("2", { exact: true })).toBeVisible()
  await expect(dialog.getByLabel("报告A 的 Token 限额", { exact: true })).toHaveValue("50")
  await expect(save).toBeDisabled()
  expect(writes).toEqual([])

  await daily.fill("210")
  await save.click()
  await expect(dialog.getByText("限额已在 Bamboo 中更新。请核对最新值后再保存。", { exact: true })).toBeVisible()
  await expect(daily).toHaveValue("350")
  await expect(save).toBeDisabled()
  expect(writes).toEqual([{ binding: scope.binding, authority_epoch: 1, expected_revision: 4,
    limits: { work_tokens: { A: 50 }, utc_day_tokens: 210, total_tokens: 500 } }])
  await daily.fill("420")
  await save.click()
  await expect(dialog.getByText("已从 Bamboo 确认保存的限额。", { exact: true })).toBeVisible()
  await expect(daily).toHaveValue("420")
  await expect(save).toBeDisabled()
  expect(writes).toHaveLength(2)
  expect(writes[1]).toEqual({ binding: scope.binding, authority_epoch: 1, expected_revision: 5,
    limits: { work_tokens: { A: 50 }, utc_day_tokens: 420, total_tokens: 500 } })
  expect(reads).toBeGreaterThanOrEqual(3)
  await testInfo.attach("work-token-limits", { body: await dialog.screenshot(), contentType: "image/png" })

  const readsBeforeRefusal = reads
  await daily.fill("450")
  await save.click()
  await expect(dialog.getByRole("alert")).toHaveText("resource_blocked: budget configuration audit is full")
  await expect(daily).toHaveValue("450")
  expect(reads).toBe(readsBeforeRefusal)
})

test("Work token limits do not expose a form after the Host denies the read", async ({ page }) => {
  await setup(page)
  const methods: string[] = []
  await page.route(routePattern, (route) => {
    methods.push(route.request().method())
    return route.fulfill({ status: 403, json: { error: "scope_denied: verified owner access required" } })
  })
  const dialog = await openWork(page)
  await expect(dialog.getByText("Bamboo 拒绝访问此工作范围的限额。", { exact: true })).toBeVisible()
  await expect(dialog.getByLabel("每日限额（UTC）", { exact: true })).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: "保存限额", exact: true })).toHaveCount(0)
  expect(methods).toEqual(["GET"])
})
