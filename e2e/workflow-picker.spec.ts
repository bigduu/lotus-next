import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { chooseWorkflow } from "./support/workflowPicker.js"

const sessionId = "all-surface-session"
const date = "2026-09-03T00:00:00.000Z"
const session = {
  id: sessionId, title: "Workflow picker", kind: "root", root_session_id: sessionId, project_id: "workflow-project",
  model: "fixture-model", model_ref: { provider: "fixture-provider", model: "fixture-model" },
  created_at: date, updated_at: date, last_activity_at: date, message_count: 0,
  is_running: false, last_run_status: "completed", has_pending_question: false, permission_mode: "default",
}
const review = {
  id: "release-review", name: "发布复核", description: "Review the release notes",
  source: "project", kind: "orchestration", revision: 7, status: "valid", winner: true,
  invocation_policy: { explicit: true }, argument_schema: { type: "object" },
}
const catalog = [
  ...Array.from({ length: 36 }, (_, index) => ({ ...review, id: `workflow-${index}`, name: `Workflow ${index}` })),
  { ...review, source: "user", revision: 4, winner: false },
  { ...review, id: "release-inactive", revision: 6, status: "invalid" },
  review,
  { ...review, id: "release-checklist", name: "发布清单", revision: 2, invocation_policy: { explicit: false } },
]

async function fixture(page: Page, locale = "zh-CN") {
  await page.addInitScript(({ id, locale }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
    localStorage.setItem("lotus_ui_locale_v1", locale)
  }, { id: sessionId, locale })
  const observation = await installArtifactRuntime(page, standaloneScenario)
  const mutations: string[] = []
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() !== "GET" && /\/workflow-(runs|proposals|definitions)(\/|$)/.test(path)) mutations.push(path)
  })
  await page.route("**/api/v1/sessions?*", (route) => route.fulfill({
    json: { sessions: [session], total: 1, limit: 200, offset: 0 },
  }))
  await page.route(`**/api/v1/sessions/${sessionId}`, (route) => route.fulfill({ json: { session } }))
  await page.route(`**/api/v1/sessions/${sessionId}/workflow-runs`, (route) => route.fulfill({ json: [] }))
  return { observation, mutations }
}

async function openWorkflowRuns(page: Page, english = false) {
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("banner").getByRole("button", { name: english ? "More" : "更多", exact: true }).click()
  await page.getByRole("menuitem", { name: english ? "Workflow runs" : "编排运行", exact: true }).click()
  return page.getByRole("dialog", { name: english ? "Workflow runs" : "编排运行", exact: true })
}

test("searches a large catalog with shared keyboard and IME behavior and preserves eligibility", async ({ page }) => {
  const { observation, mutations } = await fixture(page)
  await page.route("**/api/v1/bamboo/workflow-catalog?*", (route) => route.fulfill({ json: { revision: 1, entries: catalog } }))
  const dialog = await openWorkflowRuns(page)
  const runPicker = dialog.getByRole("button", { name: "选择编排", exact: true })
  const search = dialog.getByRole("combobox", { name: "搜索工作流", exact: true })
  const start = dialog.getByRole("button", { name: "启动运行", exact: true })
  await expect(runPicker).toBeEnabled()
  await runPicker.press("Enter")
  await expect(search).toBeFocused()
  await search.fill("没有这个工作流")
  await expect(dialog.getByText("没有匹配的目录工作流", { exact: true })).toBeVisible()
  await search.fill("发布复核")
  const results = dialog.getByRole("listbox").getByRole("option")
  await expect(results).toHaveCount(3)
  await expect(results.filter({ hasText: "用户 · r4" })).toContainText("不是当前生效的来源")
  await expect(results.filter({ hasText: "项目 · r6" })).toContainText("定义无效")
  await expect(results.filter({ hasText: "用户 · r4" })).toHaveAttribute("aria-disabled", "true")
  await expect(results.filter({ hasText: "项目 · r6" })).toHaveAttribute("aria-disabled", "true")
  await search.press("ArrowDown")
  const eligible = results.filter({ hasText: "项目 · r7" })
  await expect(eligible).toHaveAttribute("aria-selected", "true")
  await expect(start).toBeDisabled()
  await search.dispatchEvent("compositionstart", { data: "发" })
  await search.press("Enter")
  await expect(search).toBeFocused()
  await expect(start).toBeDisabled()
  await search.dispatchEvent("compositionend", { data: "发布复核" })
  await search.press("Enter")
  await expect(runPicker).toBeFocused()
  await expect(runPicker).toContainText("项目 · r7")
  await expect(start).toBeEnabled()

  await runPicker.click()
  await search.fill("发布清单")
  await expect(dialog.getByRole("option")).toContainText("不允许显式选择")
  await search.press("Escape")
  await expect(search).toHaveCount(0)
  await expect(dialog).toBeVisible()
  await expect(runPicker).toBeFocused()
  await expect(runPicker).toContainText("项目 · r7")
  await dialog.getByRole("button", { name: "清除工作流选择" }).click()
  await expect(start).toBeDisabled()

  await dialog.getByRole("button", { name: "教一个工作流", exact: true }).click()
  const create = dialog.getByRole("button", { name: "新建工作流", exact: true })
  const teachPicker = dialog.getByRole("button", { name: "选择现有工作流", exact: true })
  await expect(create).toBeVisible()
  await expect(create).toHaveAttribute("aria-pressed", "true")
  await teachPicker.click()
  await expect(search).toBeFocused()
  await search.fill("发布复核 r4")
  await expect(dialog.getByRole("option")).toContainText("这里仅支持修订项目工作流。")
  await search.fill("发布清单")
  await expect(dialog.getByRole("option")).not.toHaveAttribute("aria-disabled", "true")
  await search.press("ArrowDown")
  await search.press("Enter")
  await expect(teachPicker).toHaveText(/发布清单.*项目 · r2/)
  await expect(create).toHaveAttribute("aria-pressed", "false")
  await create.click()
  await expect(teachPicker).toHaveText("选择现有工作流")
  expect(mutations).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("reports loading, refresh failures and empty catalogs while keeping teaching text and exact targets", async ({ page }) => {
  const { observation, mutations } = await fixture(page)
  let release!: () => void
  const firstResponse = new Promise<void>((resolve) => { release = resolve })
  let revision = 1
  let entries = [review]
  let failed = false
  await page.route("**/api/v1/bamboo/workflow-catalog?*", async (route) => {
    await firstResponse
    if (failed) return route.fulfill({ status: 503, json: { error: "fixture unavailable" } })
    return route.fulfill({ json: { revision, entries } })
  })
  const dialog = await openWorkflowRuns(page)
  const run = dialog.getByRole("region", { name: "启动编排", exact: true })
  await expect(run.getByRole("status")).toHaveText("加载中…")
  await expect(run.getByRole("button", { name: "选择编排", exact: true })).toBeDisabled()
  release()
  await dialog.getByRole("button", { name: "教一个工作流", exact: true }).click()
  await chooseWorkflow(dialog, review.name, "项目 · r7", "选择现有工作流")
  const instruction = dialog.getByRole("textbox", { name: "这个工作流应该怎么做？", exact: true })
  const generate = dialog.getByRole("button", { name: "生成草稿", exact: true })
  const refresh = dialog.getByRole("button", { name: "刷新", exact: true })
  await instruction.fill("核对发布说明")
  await expect(generate).toBeEnabled()

  revision = 2
  entries = [{ ...review, revision: 8 }]
  await refresh.click()
  await expect(dialog.getByRole("alert")).toHaveText("所选工作流版本已不可用，请重新选择教学版本。")
  await expect(dialog.getByRole("button", { name: "选择现有工作流", exact: true })).toContainText("项目 · r7")
  await expect(instruction).toHaveValue("核对发布说明")
  await expect(generate).toBeDisabled()
  await chooseWorkflow(dialog, review.name, "项目 · r8", "选择现有工作流")
  await expect(generate).toBeEnabled()

  failed = true
  await refresh.click()
  await expect(dialog.getByRole("alert")).toHaveText("工作流目录暂不可用，请刷新重试。")
  await expect(generate).toBeDisabled()
  failed = false
  revision = 3
  entries = []
  await refresh.click()
  await expect(dialog.getByText("当前会话目录中没有编排工作流。", { exact: true })).toBeVisible()
  const create = dialog.getByRole("button", { name: "新建工作流", exact: true })
  await create.click()
  await expect(generate).toBeEnabled()
  await expect(instruction).toHaveValue("核对发布说明")
  expect(mutations).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("uses English picker copy on a narrow viewport", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "phone-chromium", "English phone coverage")
  await fixture(page, "en-US")
  await page.route("**/api/v1/bamboo/workflow-catalog?*", (route) => route.fulfill({ json: { revision: 1, entries: [review] } }))
  const dialog = await openWorkflowRuns(page, true)
  await dialog.getByRole("button", { name: "Teach a workflow", exact: true }).click()
  await expect(dialog.getByRole("button", { name: "New workflow", exact: true })).toBeVisible()
  await dialog.getByRole("button", { name: "Choose an existing workflow", exact: true }).click()
  const search = dialog.getByRole("combobox", { name: "Search workflows", exact: true })
  await expect(search).toBeFocused()
  await search.fill("release-review")
  await expect(dialog.getByRole("option")).toContainText("Project · r7")
  const list = await dialog.getByRole("listbox").boundingBox()
  expect(list).not.toBeNull()
  expect(list!.x).toBeGreaterThanOrEqual(0)
  expect(list!.x + list!.width).toBeLessThanOrEqual(page.viewportSize()!.width)
})
