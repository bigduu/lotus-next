import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const id = "all-surface-session"
const at = "2026-10-07T00:00:00.000Z"
const patch = "--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-const retries = 1\n+const retries = 3"
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScLruQAAAABJRU5ErkJggg=="
const fence = (blocks: unknown[]) => "```lotus-ui\n" + JSON.stringify({ version: 3, blocks }) + "\n```"

function pair(key: string, name: string, content: string, cmd?: string) {
  return [
    { id: key, role: "assistant", content: "", created_at: at,
      tool_calls: [{ id: key, type: "function", function: { name, arguments: JSON.stringify({ cmd }) } }] },
    { id: key + "-result", role: "tool", tool_call_id: key, tool_success: true, content, created_at: at,
      content_parts: name === "view_image" ? [{ type: "image_url", image_url: { url: image } }] : undefined },
  ]
}

async function open(page: Page, blocks: unknown[], tools: unknown[] = []) {
  await page.addInitScript(session => {
    if (window !== window.top) return
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", session)
    localStorage.setItem("copilot_ui_theme_v1", innerWidth < 600 ? "dark" : "light")
  }, id)
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "request", role: "user", content: "Release checks", created_at: at },
    ...tools,
    { id: "answer", role: "assistant", content: fence(blocks), created_at: "2026-10-07T00:00:12.000Z" },
  ])
  await page.route("**/api/v1/task/" + id, route => route.fulfill({ json: {
    session_id: id, title: "Review", version: 2, created_at: at, updated_at: at,
    items: [
      { id: "read", description: "Inspect inputs", status: "completed", depends_on: [], notes: "" },
      { id: "write", description: "Publish report", status: "blocked", depends_on: ["read"], notes: "Waiting for review" },
    ],
  } }))
  const writes: string[] = []
  page.on("request", request => {
    if (request.method() === "POST" && /\/(chat|task-requests|decision)$/.test(request.url())) writes.push(request.url())
  })
  await page.goto(standaloneScenario.entryUrl)
  const root = page.locator(".lotus-library")
  await expect(root).toBeVisible()
  // Detach the reader from the live bottom before inspecting tall cards.
  const viewport = page.locator("[data-history-viewport]").first()
  await viewport.dispatchEvent("wheel", { deltaY: -1000 })
  await root.evaluate(node => node.scrollIntoView({ block: "start", behavior: "instant" }))
  return {
    root, block: (type: string) => root.locator('[data-ui-block="' + type + '"]'),
    async check() {
      expect(writes).toEqual([])
      expect(observation.pageErrors).toEqual([])
      expect(await root.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(2)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    },
  }
}

test("composes file, command, test and usage views from this answer's tool activity", async ({ page }, info) => {
  const f = await open(page, [
    { type: "diff", source: "turn.fileChanges", mode: "split" }, { type: "fileTree", source: "turn.fileChanges" },
    { type: "testReport", source: "turn.testResults" }, { type: "terminal", source: "turn.commands" },
    { type: "timeline", source: "turn.events" }, { type: "dashboard", source: "turn.usage" },
    { type: "gallery", source: "turn.images" }, { type: "diff", source: "turn.gitDiff" },
  ], [
    ...pair("edit", "Edit", JSON.stringify({ operation: "edit", file_path: "src/app.ts", diff: { unified: patch } })),
    ...pair("tests", "exec_command", JSON.stringify({ status: "completed", exit_code: 0, output: "Tests  5 passed (5)" }), "npm test"),
    ...pair("picture", "view_image", "Screenshot"),
    ...pair("git", "exec_command", JSON.stringify({ exit_code: 0, output: "diff --git a/app.ts b/app.ts\n" + patch }), "git diff"),
  ])
  const diff = f.block("diff").first()
  await expect(diff.locator(".lv-patch")).toContainText("retries = 3")
  await expect(f.block("diff").last()).toContainText("git diff")
  await f.block("fileTree").locator(".lv-file").click()
  await expect(f.block("fileTree").locator(".lv-patch")).toContainText("retries = 1")
  await expect(f.block("testReport")).toContainText("npm test")
  await expect(f.block("testReport").locator('[data-outcome="passed"]')).toContainText("5")
  await expect(f.block("terminal").locator(".lv-command")).toHaveCount(2)
  await expect(f.block("timeline").locator(".lv-event")).toHaveCount(4)
  await expect(f.block("dashboard").locator(".lv-metrics")).toContainText("4")
  await expect(f.block("gallery").locator("img")).toHaveCount(1)
  await diff.screenshot({ path: info.outputPath("diff.png"), scale: "css" })
  await f.check()
})

test("binds the board, graph and permission slot to the active session", async ({ page }, info) => {
  const f = await open(page, [
    { type: "row", children: [{ type: "progress", source: "session.tasks" }, { type: "metric", source: "session.tasks", field: "blocked" }] },
    { type: "kanban", source: "session.tasks" }, { type: "dag", source: "session.tasks" },
    { type: "approval", source: "session.approval" },
  ])
  await expect(f.block("progress")).toContainText("50%")
  await expect(f.block("kanban").locator('[data-lane="blocked"]')).toContainText("Publish report")
  await f.block("dag").locator('[data-task-id="write"]').click()
  await expect(f.block("dag")).toContainText("Waiting for review")
  await expect(f.block("approval").locator("button")).toHaveCount(0)
  await f.block("kanban").screenshot({ path: info.outputPath("board.png"), scale: "css" })
  await f.block("kanban").locator("[data-task-retry]").click()
  await expect(page.getByRole("dialog")).toContainText("Publish report")
  await page.keyboard.press("Escape")
  await f.check()
})

test("keeps answer data and static HTML local and stages reviewed form values without sending", async ({ page }, info) => {
  const traps: string[] = []
  await page.route("https://invalid.example/**", route => { traps.push(route.request().url()); return route.abort() })
  const grid = { source: "answer.data", title: "Latency", columns: ["Service", "ms"], rows: [["Atlas", 42], ["Iris", 13]] }
  const f = await open(page, [
    { type: "chart", source: "answer.data", kind: "bar", title: "Latency (ms)", points: [["Atlas", 42], ["Iris", 13]] },
    { type: "table", ...grid }, { type: "comparison", ...grid },
    { type: "form", source: "answer.data", title: "Release", fields: [{ type: "text", label: "Name", required: true }] },
    { type: "diff", source: "answer.patch", patch },
    { type: "preview", source: "answer.html", html: '<h2>Report</h2><img src="https://invalid.example/trap"><script>location.href="https://invalid.example/script"</script>' },
  ])
  await expect(f.block("chart")).toContainText("Atlas")
  await f.block("chart").screenshot({ path: info.outputPath("chart.png"), scale: "css" })
  await f.block("table").getByRole("searchbox").fill("iri")
  await expect(f.block("table").locator("tbody tr")).toHaveCount(1)
  await f.block("comparison").locator("tbody button").first().click()
  await expect(f.block("comparison").locator("pre")).toContainText("Atlas")
  await expect(f.block("diff")).toContainText("retries = 3")
  await expect(f.block("preview").frameLocator("iframe").locator("h2")).toHaveText("Report")
  await expect(f.block("preview").frameLocator("iframe").locator("script,img")).toHaveCount(0)
  expect(traps).toEqual([])
  const form = f.block("form")
  const editor = page.locator("#lotus-message-input")
  await editor.fill("Keep this draft")
  await form.getByRole("textbox").fill("Orchid")
  await form.getByRole("button").first().click()
  await expect(form.locator("pre")).toContainText("Orchid")
  await form.getByRole("button").last().click()
  await expect(editor).toContainText("Keep this draft")
  await expect(editor).toContainText("Orchid")
  await editor.fill("/ui")
  await page.getByRole("option").filter({ hasText: "/ui" }).click()
  await expect(editor).toContainText("turn.fileChanges")
  await f.check()
})
