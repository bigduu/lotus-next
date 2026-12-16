import { randomUUID } from "node:crypto"
import { expect, test, type APIResponse, type Locator, type Response } from "@playwright/test"
import type { ProjectBoardPage, WorkPlanningCommand } from "../src/services/tickets/projectBoard"
import type { TicketScope } from "../src/services/tickets/types"

async function json<T>(pending: APIResponse | Response | Promise<APIResponse | Response>): Promise<T> {
  const response = await pending
  if (!response.ok()) throw new Error(`${response.status()} ${response.url()} — ${await response.text()}`)
  return response.json()
}

test("production Project Work filters and edits planning on the authoritative Host", async ({ page }, testInfo) => {
  const baseUrl = process.env.LOTUS_REAL_BAMBOO_BASE_URL
  const workspace = process.env.LOTUS_REAL_BAMBOO_SPRINT_WORKSPACES
  if (!baseUrl || !workspace) throw new Error("Start the isolated Bamboo Project Work fixture")

  const api = (path: string) => new URL(`/api/v1/${path}`, baseUrl).href
  const post = <T>(path: string, data: unknown) => json<T>(page.request.post(api(path), { data }))
  const update = async (operations: unknown[]) => {
    const scope = await json<TicketScope>(page.request.get(api("tickets/scope")))
    if (!scope.overview || !scope.binding || !scope.mutation_enabled || scope.dispatch_enabled) {
      throw new Error("Project Work requires the isolated writable Ticket scope with dispatch disabled")
    }
    return post<{ principal: string }>("tickets/update", {
      operation_id: randomUUID(), binding: scope.binding, expected_seq: scope.overview.snapshot.seq,
      expected_epoch: scope.overview.snapshot.authority_epoch, operations,
    })
  }
  const projectName = "Lotus Work Planning E2E"
  const project = await post<{ id: string }>("projects", { name: projectName, project_path: `${workspace}/planning` })
  const probe = await post<{ project_board_planning_v1?: boolean }>("tickets/project-board", { project_id: project.id, limit: 1 })
  const supported = probe.project_board_planning_v1 === true
  const count = supported ? 102 : 1

  for (let start = 0; start < count; start += 24) {
    const operations = Array.from({ length: Math.min(24, count - start) }, (_, offset) => {
      const tempId = `work-${start + offset}`
      return [
        { op: "create", temp_id: tempId, kind: "work", parent: null, depends_on: [], contract: {
          title: `Planning ${tempId}`, objective: "Verify the Project Work board read", constraints: [],
          acceptance: ["The same snapshot can be paged after an edit"], user_acceptance_required: true, allowed_tools: ["Task"],
        } },
        { op: "associate_project", ticket_id: tempId, project_id: project.id },
      ]
    }).flat()
    expect((await update(operations)).principal).toBe("user:host-owner")
  }

  const cardDeadline = "2020-05-17T00:30:00.1234567891+08:00"
  const laterDeadline = "2020-05-16T17:00:00Z"
  let datedWork: { earlier: string; later: string } | undefined
  if (supported) {
    const first = await post<ProjectBoardPage>("tickets/project-board", { project_id: project.id, limit: 100 })
    expect(first.next_cursor).not.toBeNull()
    const last = await post<ProjectBoardPage>("tickets/project-board", { project_id: project.id, limit: 100,
      cursor: first.next_cursor, fixed_commit: first.snapshot.commit })
    const rows = [...first.data.rows, ...last.data.rows]
    expect(rows).toHaveLength(count)
    const earlier = rows[2].ticket.id, later = rows[1].ticket.id
    datedWork = { earlier, later }
    for (let start = 0; start < rows.length; start += 24) {
      await update(rows.slice(start, start + 24).map(({ ticket }, offset) => ({
        op: "set_planning_metadata", ticket_id: ticket.id, expected_record_revision: ticket.record_revision,
        priority: start + offset === count - 1 ? "low" : "high",
        expected_completion_at: ticket.id === earlier ? cardDeadline : ticket.id === later ? laterDeadline : null,
      })))
    }
  }

  const responseFor = (selection: { priority?: string; order?: string; overdue?: boolean; paged?: boolean } = {}) =>
    page.waitForResponse((response) => {
      if (response.url() !== api("tickets/project-board") || response.request().method() !== "POST") return false
      const body = response.request().postDataJSON()
      return body.project_id === project.id && body.priority === selection.priority && body.order === selection.order
        && Boolean(body.overdue_as_of) === Boolean(selection.overdue) && Boolean(body.cursor) === Boolean(selection.paged)
    })
  await page.addInitScript(() => localStorage.setItem("lotus_ui_locale_v1", "zh-CN"))
  await page.goto(baseUrl)
  await page.getByRole("button", { name: "切换为项目视图", exact: true }).click()
  const [initial] = await Promise.all([
    json<ProjectBoardPage>(responseFor()),
    page.getByRole("button", { name: `${projectName} 工单看板`, exact: true }).click(),
  ])
  expect(initial.data.counts.total).toBe(count)
  const board = page.getByTestId("project-work-board")
  const order = board.getByTestId("project-work-order")
  const priority = board.getByTestId("project-work-priority-filter")
  const deadline = board.getByTestId("project-work-deadline-filter")
  const card = (id: string) => board.getByTestId(`project-work-${id}`)
  if (!supported) {
    expect(process.env.LOTUS_REQUIRE_PROJECT_PLANNING, "The selected Host must have Bamboo #3713").not.toBe("1")
    await expect(board.getByTestId("project-work-planning-unsupported")).toBeVisible()
    await expect(card(initial.data.rows[0].ticket.id)).toBeVisible()
    await expect(order).toHaveCount(0)
    await card(initial.data.rows[0].ticket.id).click()
    await expect(board.getByTestId("project-work-details")).toBeVisible()
    await expect(board.getByTestId("project-work-planning-controls")).toHaveCount(0)
    return
  }
  if (!datedWork) throw new Error("The planning fixture did not produce the dated Work")

  await expect(order).toBeVisible({ timeout: 7_000 })
  await order.focus()
  await page.keyboard.press("Tab")
  await expect(priority).toBeFocused()
  await Promise.all([json(responseFor({ priority: "high" })), priority.selectOption("high")])
  const selected = { priority: "high", order: "expected_completion" }
  const [first] = await Promise.all([
    json<ProjectBoardPage>(responseFor(selected)), order.selectOption(selected.order),
  ])
  expect(first.data.counts.total).toBe(101)
  expect(first.data.rows).toHaveLength(100)
  expect(first.next_cursor).not.toBeNull()
  expect(first.data.rows.slice(0, 2).map(({ ticket }) => ticket.id)).toEqual([datedWork.earlier, datedWork.later])
  await expect(card(datedWork.earlier)).toContainText(cardDeadline)
  const firstRest = await post<ProjectBoardPage>("tickets/project-board", { project_id: project.id, limit: 100,
    ...selected, cursor: first.next_cursor, fixed_commit: first.snapshot.commit })
  expect(firstRest.data.rows).toHaveLength(1)
  const movedRow = firstRest.data.rows[0]
  await update([{ op: "set_planning_metadata", ticket_id: movedRow.ticket.id,
    expected_record_revision: movedRow.ticket.record_revision, priority: "low", expected_completion_at: null }])
  const [secondResponse] = await Promise.all([
    responseFor({ ...selected, paged: true }), board.getByRole("button", { name: "加载更多", exact: true }).click(),
  ])
  expect(secondResponse.request().postDataJSON()).toMatchObject({ ...selected, cursor: first.next_cursor, fixed_commit: first.snapshot.commit })
  const second = await json<ProjectBoardPage>(secondResponse)
  expect(second.snapshot).toEqual(first.snapshot)
  expect(second.data.counts.total).toBe(101)
  expect(second.data.rows.map(({ ticket }) => ticket.id)).toEqual([movedRow.ticket.id])
  await expect(card(movedRow.ticket.id)).toHaveCount(1)

  const [refresh] = await Promise.all([
    json<ProjectBoardPage>(responseFor(selected)), board.getByRole("button", { name: "刷新", exact: true }).click(),
  ])
  expect(refresh.snapshot.seq).toBeGreaterThan(first.snapshot.seq)
  expect(refresh.data.counts.total).toBe(100)
  await expect(card(movedRow.ticket.id)).toHaveCount(0)
  const [overdueResponse] = await Promise.all([
    responseFor({ ...selected, overdue: true }), deadline.selectOption("overdue"),
  ])
  expect(overdueResponse.request().postDataJSON().overdue_as_of).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/)
  const overdue = await json<ProjectBoardPage>(overdueResponse)
  expect(overdue.data.rows.map(({ ticket }) => ticket.id)).toEqual([datedWork.earlier, datedWork.later])
  await expect(card(datedWork.earlier)).toContainText("已逾期")
  const screenshot = async (name: string, element: Locator = board) => {
    const path = testInfo.outputPath(`${name}.png`)
    await element.screenshot({ path, animations: "disabled" })
    await testInfo.attach(name, { path, contentType: "image/png" })
  }
  await screenshot("planning-board-desktop")
  await page.setViewportSize({ width: 390, height: 844 })
  await order.focus()
  await page.keyboard.press("Tab")
  await expect(priority).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(deadline).toBeFocused()
  await screenshot("planning-board-phone")

  await card(datedWork.earlier).click()
  const editor = board.getByTestId("project-work-planning-controls")
  const editDeadline = editor.getByRole("textbox", { name: "预期完成时间", exact: true })
  const editPriority = editor.getByRole("combobox", { name: "优先级", exact: true })
  const save = editor.getByRole("button", { name: "保存规划", exact: true })
  await expect(editDeadline).toHaveValue(cardDeadline)
  await expect(editDeadline).toBeEnabled()
  await editPriority.focus()
  await page.keyboard.press("Tab")
  await expect(editDeadline).toBeFocused()
  await editDeadline.fill("2020-05-16T11:30:00")
  await expect(save).toBeDisabled()
  const authoredOffset = "2020-05-16T11:30:00.1234567891-05:00"
  await editDeadline.fill(authoredOffset)
  await expect(save).toBeEnabled()
  await editDeadline.blur()
  await screenshot("planning-editor-phone", editor)
  await page.setViewportSize({ width: 1440, height: 900 })
  await screenshot("planning-editor-desktop", editor)
  const planningResponse = async (action: () => Promise<void>) => {
    const [response] = await Promise.all([
      page.waitForResponse((candidate) => candidate.url() === api("tickets/update") && candidate.request().method() === "POST"),
      action(),
    ])
    return response
  }

  await update([{ op: "set_planning_metadata", ticket_id: datedWork.later,
    expected_record_revision: overdue.data.rows[1].ticket.record_revision, priority: "high", expected_completion_at: "2020-05-16T17:00:00.1Z" }])
  const conflict = await planningResponse(() => save.click())
  expect(conflict.status()).toBe(409)
  expect(conflict.request().postDataJSON().expected_seq).toBe(overdue.snapshot.seq)
  await expect(editor).toContainText("工单快照已变化")
  await expect(editDeadline).toHaveValue(authoredOffset)
  await expect(save).toBeDisabled()
  const [latest] = await Promise.all([
    json<ProjectBoardPage>(responseFor({ ...selected, overdue: true })),
    editor.getByRole("button", { name: "重新加载工单", exact: true }).click(),
  ])
  expect(latest.snapshot.seq).toBeGreaterThan(overdue.snapshot.seq)
  await expect(editDeadline).toHaveValue(authoredOffset)
  await expect(save).toBeEnabled()

  type PlanningReceipt = { operation_id: string; principal: string; committed_seq: number }
  let edited: { command: WorkPlanningCommand; receipt: PlanningReceipt } | undefined
  await page.route(api("tickets/update"), async (route) => {
    try {
      const receipt = await json<PlanningReceipt>(route.fetch())
      edited = { command: route.request().postDataJSON(), receipt }
    } finally {
      // Let Bamboo commit the request while the browser loses its response.
      await route.abort("failed")
    }
  }, { times: 1 })
  await save.click()
  await expect(editor).toContainText("Bamboo 可能已保存此请求")
  await expect(editDeadline).toHaveValue(authoredOffset)
  if (!edited) throw new Error("The Host did not commit the intercepted planning request")
  expect(edited.command).toMatchObject({
    operation_id: edited.receipt.operation_id,
    expected_seq: latest.snapshot.seq, expected_epoch: latest.snapshot.authority_epoch,
    operations: [{ op: "set_planning_metadata", ticket_id: datedWork.earlier, expected_record_revision: overdue.data.rows[0].ticket.record_revision,
      priority: "high", expected_completion_at: authoredOffset }],
  })
  expect(edited.receipt.principal).toBe("user:host-owner")
  expect(edited.command.operation_id).not.toBe(conflict.request().postDataJSON().operation_id)
  const replay = await planningResponse(() => editor.getByRole("button", { name: "重试同一操作", exact: true }).click())
  expect(replay.request().postDataJSON()).toEqual(edited.command)
  expect(await json<PlanningReceipt>(replay)).toEqual(edited.receipt)
  await expect(editor).toContainText("Bamboo 已保存工单规划。")

  const details = board.getByRole("group", { name: overdue.data.rows[0].ticket.contract.title, exact: true })
  await expect(details.locator(`time[datetime="${authoredOffset}"]`)).toBeVisible()
  await expect(editPriority).toBeEnabled()
  await editPriority.selectOption("low")
  await editor.getByRole("button", { name: "清除预期时间", exact: true }).click()
  const cleared = await planningResponse(() => save.click())
  expect(cleared.request().postDataJSON().operations).toEqual([{ op: "set_planning_metadata", ticket_id: datedWork.earlier,
    expected_record_revision: overdue.data.rows[0].ticket.record_revision + 1, priority: "low", expected_completion_at: null }])
  expect((await json<PlanningReceipt>(cleared)).operation_id).not.toBe(edited.command.operation_id)
  await expect(card(datedWork.earlier)).toHaveCount(0)
  await expect(board).toContainText("Bamboo 已保存工单规划。")
  const current = await post<ProjectBoardPage>("tickets/project-board", { project_id: project.id, limit: 100 })
  const updated = current.data.rows.find(({ ticket }) => ticket.id === datedWork.earlier)?.ticket
  expect(updated?.priority).toBe("low")
  expect(updated?.expected_completion_at ?? null).toBeNull()
})
