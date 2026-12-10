import { randomUUID } from "node:crypto"
import { expect, test, type APIResponse, type Response } from "@playwright/test"
import type { ProjectBoardPage } from "../src/services/tickets/projectBoard"
import type { SprintAction, SprintFilter, SprintInspection, SprintReceipt } from "../src/services/tickets/sprints"
import type { TicketScope } from "../src/services/tickets/types"

async function json<T>(pending: APIResponse | Response | Promise<APIResponse | Response>): Promise<T> {
  const response = await pending
  if (!response.ok()) {
    throw new Error(`${response.status()} ${response.url()} — ${await response.text()}`)
  }
  return response.json()
}

test("production Project Sprint keeps a fixed backlog page and separates current and closing counts", async ({ page }) => {
  const baseUrl = process.env.LOTUS_REAL_BAMBOO_BASE_URL
  const workspace = process.env.LOTUS_REAL_BAMBOO_SPRINT_WORKSPACES
  if (!baseUrl || !workspace) throw new Error("Set up the isolated Bamboo Sprint fixture")

  const api = (path: string) => new URL(`/api/v1/${path}`, baseUrl).href
  const post = <T>(path: string, data: unknown) => json<T>(page.request.post(api(path), { data }))
  const createProject = (name: string, folder: string) =>
    post<{ id: string }>("projects", { name, project_path: `${workspace}/${folder}` })
  const scope = () => json<TicketScope>(page.request.get(api("tickets/scope")))
  const writeContext = async () => {
    const state = await scope()
    if (!state.mutation_enabled || !state.binding || !state.overview) {
      throw new Error(`The Sprint fixture requires the writable owner Work scope: ${JSON.stringify(state.availability)}`)
    }
    const { seq, authority_epoch } = state.overview.snapshot
    return { operation_id: randomUUID(), binding: state.binding, expected_seq: seq, expected_epoch: authority_epoch }
  }
  const workCount = 102 // One Sprint member leaves a backlog of 101 against the 100-row page limit.
  const projectName = "Lotus Sprint E2E"
  const project = await createProject(projectName, "board")
  const other = await createProject("Other Sprint E2E Project", "other")
  const scopeAtStart = await scope()
  expect(scopeAtStart).toMatchObject({ available: true, mutation_enabled: true, dispatch_enabled: false })

  const seedWork = async (projectId: string, index: number, count: number) => {
    const operations = Array.from({ length: count }, (_, offset) => {
      const tempId = `work-${index + offset}`
      return [
        {
          op: "create", temp_id: tempId, kind: "work", parent: null, depends_on: [],
          contract: {
            title: `Draft ${tempId}`, objective: "Verify Project Sprint reads",
            constraints: [], acceptance: ["The Project board shows this Work"],
            user_acceptance_required: true, allowed_tools: ["Task"],
          },
        },
        { op: "associate_project", ticket_id: tempId, project_id: projectId },
      ]
    }).flat()
    const result = await post<{ ids: Record<string, string>; principal: string }>(
      "tickets/update", { ...await writeContext(), operations },
    )
    expect(result.principal).toBe("user:host-owner")
    return Object.values(result.ids)
  }
  const workIds: string[] = []
  for (let index = 0; index < workCount; index += 24) {
    workIds.push(...await seedWork(project.id, index, Math.min(24, workCount - index)))
  }
  const [outsider] = await seedWork(other.id, 0, 1)
  const [original] = workIds
  const sprintId = randomUUID()
  const inspect = () => post<SprintInspection>("tickets/sprints/inspect",
    { project_id: project.id, sprint_id: sprintId, fixed_commit: null })
  const plan = async (action: SprintAction) => post<SprintReceipt>("tickets/sprints/command", {
    ...await writeContext(), project_id: project.id, sprint_id: sprintId, source: "Lotus Sprint E2E fixture", action,
  })
  await plan({ op: "create", definition: { name: "TCP Sprint", goal: "Check the Sprint board", starts_at: null, ends_at: null } })
  await plan({ op: "add", work_id: original, expected_revision: (await inspect()).data.sprint.revision })

  const waitForBoard = (kind?: SprintFilter["kind"], paginated = false) => page.waitForResponse((response) => {
    if (response.url() !== api("tickets/project-board") || response.request().method() !== "POST") return false
    const body = response.request().postDataJSON()
    return body.project_id === project.id && body.sprint_filter?.kind === kind && Boolean(body.cursor) === paginated
  })
  const waitForCommand = (op: SprintAction["op"]) => page.waitForResponse((response) =>
    response.url() === api("tickets/sprints/command") && response.request().method() === "POST"
    && response.request().postDataJSON().action.op === op)
  await page.addInitScript(() => localStorage.setItem("lotus_ui_locale_v1", "zh-CN"))
  await page.goto(baseUrl)
  await page.getByRole("button", { name: "切换为项目视图", exact: true }).click()
  const [all] = await Promise.all([
    json<ProjectBoardPage>(waitForBoard()),
    page.getByRole("button", { name: `${projectName} 看板`, exact: true }).click(),
  ])
  expect(all.data).toMatchObject({ project_id: project.id, counts: { total: workCount, todo: workCount } })
  const board = page.getByTestId("project-work-board")
  const card = (id: string) => board.getByTestId(`project-work-${id}`)
  const filter = board.getByTestId("project-sprint-filter")
  const sprintValue = `sprint:${sprintId}`
  await expect(filter.locator(`option[value="${sprintValue}"]`)).toHaveCount(1)
  const [planned] = await Promise.all([
    json<ProjectBoardPage>(waitForBoard("sprint")), filter.selectOption(sprintValue),
  ])
  expect(planned.data.rows.map((row) => row.ticket.id)).toEqual([original])
  await expect(card(original)).toBeVisible()
  await expect(card(outsider)).toHaveCount(0)

  const [backlog] = await Promise.all([
    json<ProjectBoardPage>(waitForBoard("backlog")), filter.selectOption("backlog"),
  ])
  expect(backlog.data.counts.total).toBe(workCount - 1)
  expect(backlog.data.rows).toHaveLength(100)
  expect(backlog.next_cursor).not.toBeNull()
  const firstPageIds = new Set(backlog.data.rows.map((row) => row.ticket.id))
  const moved = workIds.find((id) => id !== original && !firstPageIds.has(id))
  if (!moved) throw new Error("Expected a second page of backlogged Work")
  await expect(card(original)).toHaveCount(0)
  await plan({ op: "add", work_id: moved, expected_revision: (await inspect()).data.sprint.revision })

  const [next] = await Promise.all([
    waitForBoard("backlog", true),
    board.getByRole("button", { name: "加载更多", exact: true }).click(),
  ])
  expect(next.request().postDataJSON()).toMatchObject({
    sprint_filter: { kind: "backlog" }, cursor: backlog.next_cursor, fixed_commit: backlog.snapshot.commit,
  })
  const oldPage = await json<ProjectBoardPage>(next)
  expect(oldPage.snapshot).toEqual(backlog.snapshot)
  expect(oldPage.data.counts).toEqual(backlog.data.counts)
  expect(oldPage.data.rows.map((row) => row.ticket.id)).toEqual([moved])
  await expect(card(moved)).toHaveCount(1)
  await expect(board.getByRole("button", { name: "加载更多", exact: true })).toHaveCount(0)

  const [updatedSprint] = await Promise.all([
    json<ProjectBoardPage>(waitForBoard("sprint")), filter.selectOption(sprintValue),
  ])
  expect(updatedSprint.snapshot.seq).toBeGreaterThan(backlog.snapshot.seq)
  expect(updatedSprint.data.rows.map((row) => row.ticket.id).sort()).toEqual([original, moved].sort())
  await expect(card(moved)).toBeVisible()
  await board.getByTestId("project-sprint-planning").locator("summary").click()
  const planning = board.getByTestId("sprint-owner-controls")
  await Promise.all([
    json<SprintReceipt>(waitForCommand("start")),
    planning.getByRole("button", { name: "开始 Sprint 规划", exact: true }).click(),
  ])

  const active = await inspect()
  expect(active.data.sprint.status).toBe("active")
  await planning.getByRole("button", { name: "重新核对最新 Sprint", exact: true }).click()
  const closeButton = planning.getByRole("button", { name: "关闭 Sprint", exact: true })
  await expect(closeButton).toBeDisabled()
  const destinations = { [original]: { destination: "backlog" }, [moved]: { destination: "backlog" } }
  for (const id of [original, moved]) {
    await planning.getByRole("combobox", { name: `Work 去向: ${id}`, exact: true }).selectOption("backlog")
  }
  const [close] = await Promise.all([waitForCommand("close"), closeButton.click()])
  expect(close.request().postDataJSON()).toMatchObject({
    project_id: project.id, sprint_id: sprintId, binding: scopeAtStart.binding,
    expected_seq: active.snapshot.seq, expected_epoch: active.snapshot.authority_epoch,
    action: { op: "close", expected_revision: active.data.sprint.revision, dispositions: destinations, target_revisions: {} },
  })
  const closed = await json<SprintReceipt>(close)
  expect(closed.closure?.counts).toMatchObject({ total: 2, cancelled: 0, unfinished: 2 })
  expect(closed.closure?.members).toMatchObject({
    [original]: { disposition: { disposition: "backlog" } },
    [moved]: { disposition: { disposition: "backlog" } },
  })
  const frozen = board.getByTestId("project-sprint-closure-counts")
  await expect(frozen).toContainText("未完成 2")
  await expect(planning).toContainText("此 Sprint 已关闭")

  await post("tickets/update", { ...await writeContext(), operations: [{ op: "cancel", work_id: moved }] })
  await board.getByRole("button", { name: "刷新", exact: true }).click()
  await expect(board.getByTestId("project-sprint-current-counts")).toContainText("已取消 1")
  await expect(frozen).toContainText("已取消 0")
  await expect(frozen).toContainText("未完成 2")
  const readback = await inspect()
  expect(readback.data.current_counts).toMatchObject({ total: 2, cancelled: 1, unfinished: 1 })
  expect(readback.data.sprint.closure).toEqual(closed.closure)
})
