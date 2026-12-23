import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const id = "all-surface-session"
const at = "2026-10-07T00:00:00.000Z"
const patch = "--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-const retries = 1\n+const retries = 3"
const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScLruQAAAABJRU5ErkJggg=="
const fence = (blocks: unknown[], version: number) => "```lotus-ui\n" + JSON.stringify({ version, blocks }) + "\n```"

function pair(key: string, name: string, content: string, cmd?: string) {
  return [
    { id: key, role: "assistant", content: "", created_at: at,
      tool_calls: [{ id: key, type: "function", function: { name, arguments: JSON.stringify({ cmd }) } }] },
    { id: key + "-result", role: "tool", tool_call_id: key, tool_success: true, content, created_at: at,
      content_parts: name === "view_image" ? [{ type: "image_url", image_url: { url: image } }] : undefined },
  ]
}

async function open(page: Page, blocks: unknown[], tools: unknown[] = [], version = 3, content = fence(blocks, version)) {
  const narrow = (page.viewportSize()?.width ?? 1024) < 600
  await page.addInitScript(({ session, narrow }) => {
    if (window !== window.top) return
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", session)
    localStorage.setItem("copilot_ui_theme_v1", narrow ? "dark" : "light")
  }, { session: id, narrow })
  const observation = await installArtifactRuntime(page, standaloneScenario, [
    { id: "request", role: "user", content: "Release checks", created_at: at },
    ...tools,
    { id: "answer", role: "assistant", content, created_at: "2026-10-07T00:00:12.000Z" },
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
  const root = page.locator(".lotus-library").first()
  await expect(root).toBeVisible()
  if (narrow) await expect(page.locator("html")).toHaveClass(/dark/)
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

test("links v4 selections and a reserve slider to a local order estimate", async ({ page }, info) => {
  const f = await open(page, [
    { type: "heading", text: "Saturday led with 119 cups" },
    { type: "text", text: "Choose a day and allow for extra demand." },
    { type: "bars", id: "cups", label: "Daily sales", selected: 1, series: ["Latte", "Americano"],
      points: [["Fri", 42, 30], ["Sat", 68, 51], ["Sun", 57, 43]] },
    { type: "divider" },
    { type: "slider", id: "extra", label: "Reserve", min: 0, max: 50, step: 5, value: 10, unit: "%" },
    { type: "grid", columns: 2, children: [
      { type: "value", label: "Required", id: "need", expr: ["ceil", ["/", ["*", "cups", ["+", 100, "extra"]], 100]], unit: "cups" },
      { type: "value", label: "Cost", prefix: "¥", expr: ["if", [">", "need", 100], 650, 360] },
    ] },
    { type: "box", tone: "warm", children: [{ type: "row", children: [
      { type: "icon", name: "package" }, { type: "text", text: "Buy whole bags." }, { type: "badge", text: "Estimate" },
    ] }] },
  ], [], 4)
  const totals = f.block("value").locator("output")
  await expect(totals).toHaveText(["131cups", "¥650"])
  await expect(f.root.locator(".library-heading")).toHaveCount(0)
  await f.root.screenshot({ path: info.outputPath("calculator.png") })
  await f.block("bars").getByText("Fri").click()
  await expect(totals).toHaveText(["80cups", "¥360"])
  await f.root.getByRole("slider").press("End")
  await expect(totals).toHaveText(["108cups", "¥650"])
  await f.check()
})

test("v4 links existing data controls and preserves access to the full recorded patch", async ({ page }, info) => {
  const f = await open(page, [
    { type: "diff", source: "turn.fileChanges" },
    { type: "segmented", id: "factor", label: "Plan", points: [["A", 1], ["B", 2]] },
    { type: "chart", source: "answer.data", id: "rate", kind: "bar", title: "Rate", points: [["X", 2], ["Y", 5]] },
    { type: "table", source: "answer.data", id: "cost", title: "Packages", field: "Cost",
      columns: ["Name", "Cost"], rows: [["One", 10], ["Two", 20]] },
    { type: "form", source: "answer.data", title: "Order", fields: [{ type: "number", label: "Quantity", min: 1 }],
      id: "qty", field: "Quantity", value: 1 },
    { type: "value", label: "Total", expr: ["*", ["*", "factor", "rate"], ["*", "cost", "qty"]] },
    { type: "grid", columns: 4, children: [{ type: "grid", columns: 4, children: [
      { type: "slider", id: "size", label: "Size", min: 1, max: 9, value: 2 },
    ] }] },
  ], pair("edit", "Edit", JSON.stringify({ operation: "edit", file_path: "app.ts", diff: { unified: patch } })), 4)
  const diff = f.block("diff")
  await expect(diff.locator(".lv-inline del")).toHaveText("1")
  await expect(diff.locator(".lv-inline ins")).toHaveText("3")
  const highlights = await diff.locator(".lv-inline del, .lv-inline ins").evaluateAll(nodes =>
    nodes.map(node => getComputedStyle(node).backgroundColor))
  expect(highlights[0]).not.toBe(highlights[1])
  expect(highlights).not.toContain("rgba(0, 0, 0, 0)")
  await diff.screenshot({ path: info.outputPath("inline.png") })
  await diff.locator(".lv-inline header button").nth(1).click()
  await expect(diff.locator(".lv-lines")).toContainText("retries = 1")
  await diff.locator(".lv-inline summary").first().click()
  await expect(diff.locator(".lv-patch")).toBeVisible()
  const width = await f.root.getByRole("slider", { name: "Size" }).evaluate(input => input.clientWidth)
  expect(width).toBeGreaterThan(110)
  const answer = f.block("value").locator("output")
  await expect(answer).toHaveText("20")
  await f.block("segmented").getByText("B").click()
  await f.block("chart").locator(".answer-legend button").last().click()
  await f.block("table").locator("tbody button").last().click()
  await f.block("form").getByRole("spinbutton").fill("3")
  await expect(answer).toHaveText("600")
  await f.block("form").getByRole("spinbutton").fill("0")
  await expect(answer).toHaveText("—")
  await f.check()
})

const jsx = (source: string) => "```lotus-jsx\n" + source + "\n```"

test("JSX shares state across regions alongside a native task panel without writing to Bamboo", async ({ page }) => {
  // Match Bamboo's worker policy, including the prohibition on WebAssembly compilation.
  await page.route("**/assets/sandbox.worker-*.js", async route => {
    const response = await route.fetch()
    await route.fulfill({ response, headers: { ...response.headers(), "content-security-policy": "default-src 'self'; script-src 'self'" } })
  })
  const f = await open(page, [], [], 4, [
    jsx('const [n,set]=useValue("n",2);return <Stack><Slider label="Cups" min={1} max={6} value={n} onChange={set}/><Button onClick={()=>set(x=>x+1)}>Add</Button></Stack>'),
    "Shared result",
    jsx('const [n]=useValue("n",2);return <Row><Metric label="Cost" value={25*n}/><svg viewBox="0 0 160 32"><rect width={n*20} height="24" fill="#247451"/></svg></Row>'),
    fence([{type:"progress",source:"session.tasks"}], 4),
  ].join("\n\n"))
  const result = page.locator(".lotus-jsx output")
  await expect(result).toHaveText("50", { timeout: 9000 })
  await f.root.getByRole("button", {name:"Add"}).click()
  await expect(result).toHaveText("75")
  const slider = f.root.getByRole("slider")
  await slider.press("End")
  await expect(result).toHaveText("150")
  await expect(slider).toBeFocused()
  await expect(page.locator(".lotus-jsx rect")).toHaveAttribute("width","120")
  await expect(page.locator('[data-ui-block="progress"]')).toBeVisible()
  await f.check()
})

test("JSX rejects host actions and leaves the native answer intact", async ({ page }) => {
  const f = await open(page, [], [], 4, jsx('return <Button source="session.approval" onClick={()=>fetch("/decision")}>Accept</Button>') +
    "\n\n" + fence([{type:"progress",source:"session.tasks"}],4))
  await expect(f.root).toHaveAttribute("data-ready","failed",{ timeout: 9000 })
  await expect(f.root.getByRole("button")).toHaveCount(0)
  await expect(page.locator('[data-ui-block="progress"]')).toBeVisible()
  await f.check()
})

test("JSX keeps examples inert and recovers from a looping callback", async ({ page }) => {
  const example = 'return <Button onClick={()=>0}>Example</Button>'
  const f = await open(page, [], [], 4, [
    jsx(example).replace("lotus-jsx", "jsx"),
    jsx(example).split("\n").map(line => "> " + line).join("\n"),
    jsx('return <Button onClick={()=>{while(true){}}}>Run locally</Button>'),
    jsx(example).slice(0,-1),
  ].join("\n\n"))
  await expect(page.locator(".lotus-jsx")).toHaveCount(1)
  await expect(page.getByRole("button",{name:"Example",exact:true})).toHaveCount(0)
  await f.root.getByRole("button",{name:"Run locally"}).click()
  await expect(f.root).toHaveAttribute("data-ready","failed")
  await f.check()
})

test("JSX keeps the search on an unchanged native table while a local value changes", async ({ page }) => {
  const f = await open(page, [], [], 4, jsx(
    'const [n,set]=useState(1);return <Stack><Table title="Items" columns={["Name","Cost"]} rows={[["Apple",2],["Pear",3]]}/><Button onClick={()=>set(n+1)}>Add</Button><Metric label="Count" value={n}/></Stack>'
  ))
  const search = f.root.getByRole("searchbox")
  await search.fill("Apple")
  await f.root.getByRole("button", { name: "Add", exact: true }).click()
  await expect(f.root.locator("output")).toHaveText("2")
  await expect(search).toHaveValue("Apple")
  await f.check()
})
