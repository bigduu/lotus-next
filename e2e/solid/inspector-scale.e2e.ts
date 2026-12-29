import { expect, test, type Locator } from "@playwright/test"
import type { HistoryResponse } from "../../src/services/chat/AgentService"
import { actorSnapshotFixture } from "../../src/test/fixtures/actorSnapshot.js"
import { installArtifactRuntime, standaloneScenario } from "../support/artifactRuntime.js"

const root = "all-surface-session"
const descendants = 360
const title = "缓存服务迁移与回归验证"
const created = "2026-12-28T09:00:00Z"
const workspace = "/workspace/gateway"
const modules = ["cache", "api", "storage", "queue", "routing", "metrics", "config", "tests"]
const filenames = ["index.ts", "client.ts", "schema.ts", "adapter.ts", "policy.ts", "client.test.ts"]

function rootHistory() {
  const messages: HistoryResponse["messages"] = []
  const edit = (path: string, line: number) => {
    const id = `edit-${messages.length}`
    messages.push({
      id, role: "assistant", content: "", created_at: created,
      tool_calls: [{ id, type: "function", function: { name: "Edit", arguments: "{}" } }],
    }, {
      id: `${id}-result`, role: "tool", tool_call_id: id, tool_success: true, created_at: created,
      content: JSON.stringify({
        operation: "Edit", file_path: `${workspace}/${path}`,
        diff: {
          unified: `--- a/${path}\n+++ b/${path}\n@@ -${line},0 +${line + 1} @@\n+export const ttl${line + 1} = ${line + 60}`,
          added_lines: 1, removed_lines: 0,
        },
      }),
    })
  }
  for (const module of modules) {
    for (let shard = 1; shard <= 10; shard++) {
      for (const file of filenames) {
        const path = `src/${module}/shard-${shard}/${file}`
        const patches = path === "src/cache/shard-1/index.ts" ? 241 : 1
        for (let line = 0; line < patches; line++) edit(path, line)
      }
    }
  }
  messages.push(
    { id: "question", role: "user", created_at: created, content: "请汇总这次缓存迁移的修改范围和回归结果。" },
    { id: "answer", role: "assistant", created_at: created, content: "已更新缓存策略和接口适配器。各分片的回归测试通过，正在复核失效时间。" },
  )
  return messages
}

async function expandTwoNestedBranches(tree: Locator) {
  await tree.press("Home")
  for (let step = 0; step < 4; step++) await tree.press("ArrowRight")
  await tree.press("ArrowDown")
}

test("Solid Inspector loads a large tree on demand and opens the selected file in Review", async ({ page, baseURL }, info) => {
  const entryUrl = new URL("/", baseURL).href
  await page.addInitScript((id) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", id)
  }, root)
  const observation = await installArtifactRuntime(page, {
    ...standaloneScenario, entryUrl, origin: new URL(entryUrl).origin,
  }, [], { serveStaticFromLocalServer: true })

  const transcript = rootHistory()
  const childChanges = transcript.filter(message => message.role === "tool").slice(-descendants)
  const startReads = Promise.withResolvers<void>()
  const snapshot = actorSnapshotFixture(root, descendants)
  const tasks = ["复核缓存失效时间", "核对接口契约", "验证重试策略", "检查并发写入", "回归分片路由", "检查监控指标"]
  const sessions = snapshot.nodes.map((node, index) => {
    node.title = index ? `${tasks[(index - 1) % tasks.length]} · 分片 ${index}` : title
    if (index > 1) {
      node.logical_state = index % 17 === 0 ? "failed" : "cold"
      node.activation = {
        activation_id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, "0")}`,
        attempt: 1, status: node.logical_state === "failed" ? "failed" : "succeeded",
      }
      node.revision.actor_directory_revision = 1
    }
    return {
      id: node.actor_id, title: node.title, title_version: 1, kind: node.role, root_session_id: root,
      parent_session_id: node.parent_actor_id, spawn_depth: node.depth, workspace_path: workspace,
      pinned: false, is_running: index === 1, created_at: created, updated_at: created,
      model: "gateway", model_ref: { provider: "local", model: "gateway" },
      message_count: index === 0 ? transcript.length : 1, subagent_count: index ? 0 : descendants,
      permission_mode: "default", root_orchestration_only: false, thinking_mode: "standard",
      root_mode_transition_epoch: 0, root_mode_birth_token: "a".repeat(64),
    }
  })
  let snapshots = 0
  const childReads: string[] = []
  const projected: string[] = []
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === "/api/v1/sessions") {
      const rows = sessions.filter(item => item.kind === url.searchParams.get("kind"))
      const offset = Number(url.searchParams.get("offset"))
      const limit = Number(url.searchParams.get("limit") ?? 200)
      return route.fulfill({ json: { sessions: rows.slice(offset, offset + limit), total: rows.length, limit, offset } })
    }
    if (path === `/api/v1/sessions/${root}`) return route.fulfill({ json: { session: sessions[0] }, headers: { ETag: '"1"' } })
    if (path === `/api/v1/metrics/sessions/${root}`) {
      const span = { started_at: created, completed_at: "2026-12-28T09:30:00Z" }
      return route.fulfill({ json: {
        session: { session_id: root, ...span, status: "completed", total_rounds: 1, tool_call_count: 720 },
        rounds: [span],
      } })
    }
    if (path === `/api/v1/actors/${root}/snapshot`) {
      snapshots++
      const media = "application/vnd.bamboo.actor-snapshot.v2+json"
      expect(route.request().headers().accept).toContain(media + ";profile=inspector")
      return route.fulfill({ contentType: media, body: JSON.stringify({
        ...snapshot, schema_version: 2, refresh_after_ms: null, snapshot_id: "as2-" + "a".repeat(64),
        nodes: snapshot.nodes.map(node => ({ ...node, local_task: null })),
      }) })
    }
    if (path === `/api/v1/history/${root}`) {
      const before = url.searchParams.get("before_message_id")
      const end = before ? Number(before) : transcript.length
      const start = Math.max(0, end - 100)
      return route.fulfill({ json: {
        session_id: root, messages: transcript.slice(start, end), is_delta: false,
        total_message_count: transcript.length, history_start_index: start,
        next_before_message_id: start ? String(start) : null,
      } })
    }
    if (path.startsWith("/api/v1/sessions/actor-") && path.endsWith("/history")) {
      const id = path.split("/").at(-2)!
      projected.push(id)
      expect(url.searchParams.get("projection")).toBe("messages")
      return route.fulfill({ json: { session_id: id, projection: "messages", is_delta: false,
        truncated: false, total_message_count: 1,
        messages: [{ id: "child-status", role: "assistant", created_at: created, content: "分片 360 的指标检查已完成。" }],
      } })
    }
    if (path.startsWith("/api/v1/history/actor-")) {
      const id = path.split("/").at(-1)!
      childReads.push(id)
      await startReads.promise
      const message = childChanges[Number(id.slice("actor-".length))]
      return route.fulfill({ json: { session_id: id, messages: [
        { ...message, id: "child-result", created_at: "2026-12-28T09:15:00Z" },
      ] } })
    }
    return route.fallback()
  })

  const capture = async (name: string) => {
    const dir = process.env.LOTUS_INSPECTOR_EVIDENCE
    if (dir) await page.screenshot({ path: `${dir}/${info.project.name}-${name}.png`, animations: "disabled" })
  }
  if (process.env.LOTUS_INSPECTOR_EVIDENCE) await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto(entryUrl)
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible()
  await expect.poll(() => snapshots).toBeGreaterThan(0)
  const snapshotReadsBeforeOpeningInspector = snapshots
  await page.locator('button[aria-controls="right-workbench"]').click()
  const panel = page.locator("#right-workbench")
  const tab = panel.getByRole("tab", { name: "检查器", exact: true })
  const openInspector = async () => {
    if (await tab.count()) await tab.click()
    else {
      await panel.getByRole("button", { name: "打开工作面板标签页" }).click()
      await panel.getByRole("menuitem", { name: "检查器", exact: true }).click()
    }
  }
  await openInspector()
  const inspector = panel.locator("[data-inspector]")
  const totals = "480 个文件 · 720 次修改"
  const disclosure = inspector.locator(".inspector-files summary")
  await expect(disclosure).toContainText("480")
  await expect(disclosure).toContainText("+720")
  const actors = inspector.getByRole("button", { name: /代理结构/ })
  await expect(actors).toHaveAttribute("aria-expanded", "false")
  expect(snapshots).toBe(snapshotReadsBeforeOpeningInspector)
  const files = inspector.locator("button.inspector-file")
  await expect(files).toHaveCount(0)
  await expect(actors).toContainText(String(descendants))
  const summaryRow = inspector.locator(".inspector-changes")
  expect((await summaryRow.boundingBox())!.height).toBeLessThan(72)
  await capture("overview")
  await actors.click()
  const tree = inspector.getByRole("tree")
  await expect(tree.getByText(/复核缓存失效时间 · 分片 1$/)).toBeVisible()
  expect(snapshots).toBeGreaterThan(snapshotReadsBeforeOpeningInspector)
  expect((await actors.locator(".inspector-file-count").boundingBox())!.height).toBeLessThan(26)
  await expect(inspector.getByRole("button", { name: /已完成.*338/ })).toBeVisible()
  await expandTwoNestedBranches(tree)
  await expect(tree.locator('[role="treeitem"][aria-level="4"]').first()).toBeVisible()
  await capture("actors")
  const actorCount = await tree.getByRole("treeitem").count()
  expect(actorCount).toBeLessThan(30)
  expect(childReads).toEqual([])
  const search = inspector.getByRole("searchbox", { name: "搜索子代理" })
  const branch = tree.locator('[data-actor-id="actor-8"]')
  await branch.locator("[data-actor-toggle]").click()
  await expect(branch).toHaveAttribute("aria-expanded", "false")
  await search.fill("分片 360")
  await expect(tree.getByRole("treeitem")).toHaveCount(4)
  await expect(tree.locator('[data-actor-id="actor-359"]')).toHaveAttribute("aria-level", "4")
  await expect(branch).toHaveAttribute("aria-expanded", "true")
  await page.mouse.move(1, 1)
  await capture("branch")
  await search.press("Escape")
  await expect(branch).toHaveAttribute("aria-expanded", "false")
  await inspector.getByRole("button", { name: /需处理.*21/ }).click()
  await expect(tree.getByRole("treeitem", { name: /失败/ }).first()).toBeVisible()
  await search.fill("actor-16")
  await expect(tree.locator('[data-actor-id="actor-16"]')).toBeVisible()
  await expect(tree.locator('[data-actor-id="actor-1"]')).toHaveCount(0)
  await inspector.locator("[data-actor-snapshot-panel] .inspector-label").click()
  await disclosure.click()
  await expect(inspector.getByText(totals)).toBeVisible()
  await expect(files).toHaveCount(5)
  const fileCount = await files.count()
  await summaryRow.scrollIntoViewIfNeeded()
  await capture("files")
  await inspector.getByRole("button", { name: "最后一页" }).click()
  await expect(files.last()).toContainText("241 次修改")
  const fileSearch = inspector.getByRole("searchbox", { name: "搜索文件、路径或子代理" })
  await fileSearch.fill("src/cache/shard-1/index.ts")
  await expect(files).toHaveCount(1)
  expect(childReads).toEqual([])
  await files.first().click()
  const review = panel.getByRole("tabpanel", { name: "审阅", exact: true })
  await expect(review.getByText(totals)).toBeVisible()
  await expect(review.locator("summary[aria-current=true]")).toContainText("src/cache/shard-1/index.ts")
  await expect.poll(() => childReads.length).toBe(4)
  await expect(review.getByText(/正在读取子代理的文件变更.*0 \/ 360/)).toBeVisible()
  await capture("loading")
  startReads.resolve()
  await expect(review.getByText("480 个文件 · 1080 次修改")).toBeVisible({ timeout: 20_000 })
  expect(new Set(childReads).size).toBe(descendants)
  await expect(review.locator("details")).toHaveCount(1)
  await expect(review.locator("button.inspector-file:visible")).toHaveCount(0)
  await expect(review.getByText("export const ttl241 = 300", { exact: false }).first()).toBeVisible()
  await capture("review")
  await review.getByRole("button", { name: "最早的修改" }).click()
  await expect(review.getByText("export const ttl1 = 60", { exact: false }).first()).toBeVisible()
  await expect(review.locator("details[open] section")).toHaveCount(10)
  const patchCount = await review.locator("details[open] section").count()
  await capture("patches")
  await review.getByRole("button", { name: "切换文件" }).click()
  await expect(review.locator("button.inspector-file:visible")).toHaveCount(4)
  await capture("switch")
  const fileFinder = review.getByRole("searchbox", { name: "搜索文件、路径或子代理" })
  await fileFinder.fill("src/tests/shard-10/client.test.ts")
  await fileFinder.press("Enter")
  await expect(review.locator("summary[aria-current=true]")).toContainText("src/tests/shard-10/client.test.ts")
  await expect(review.locator("details[open] section")).toHaveCount(2)
  await fileFinder.fill("分片 360")
  await fileFinder.press("Enter")
  await expect(review.locator("section[aria-current=true]")).toContainText("分片 360")
  if (process.env.LOTUS_INSPECTOR_EVIDENCE) console.log({
    childHistories: childReads.length,
    fileCount, actorCount, details: await review.locator("details").count(),
    patches: patchCount,
  })
  expect(projected).toEqual([])
  await openInspector()
  if (await actors.getAttribute("aria-expanded") === "false") await actors.click()
  await inspector.getByRole("button", { name: /全部/ }).first().click()
  await search.fill("分片 360")
  await search.press("Enter")
  await expect(panel.getByText("分片 360 的指标检查已完成。")).toBeVisible()
  expect(new Set(projected)).toEqual(new Set(["actor-359"]))
  expect(childReads).toHaveLength(descendants)
  expect(observation.pageErrors).toEqual([])
})
