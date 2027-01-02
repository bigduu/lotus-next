import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

async function openDeliveryInspector(page: Page, snapshot: () => Record<string, unknown>) {
  const session = "all-surface-session"
  await page.addInitScript(id => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", id)
  }, session)
  const observation = await installArtifactRuntime(page, standaloneScenario)
  await page.route("**/api/v1/sessions/all-surface-session/orchestration*", route => route.fulfill({ json: {
    session_id: session, created_at: "2026-09-03T00:00:00.000Z", ready: [], blocked: [],
    ...snapshot(),
  } }))
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "Open side panel" }).click()
  await page.locator("#right-workbench").getByRole("button", { name: "Open workbench tab" }).click()
  await page.getByRole("menuitem", { name: "Inspector", exact: true }).click()
  const panel = page.locator("[data-orchestration]")
  return { panel, observation }
}

test("the Inspector distinguishes an ended run with an open PR from verified delivery", async ({ page }, info) => {
  let merged = false
  const { panel, observation } = await openDeliveryInspector(page, () => ({
    next_action: merged ? "none" : "verify_evidence",
    delivery_status: merged ? "verified" : "completed_with_open_loops",
    delivery: {
      request: { delivery: true, repository: "org/orchard", base: "dev", head: "a".repeat(40),
        conditions: [{ kind: "ci_passed", target: "17" }, { kind: "pr_merged", target: "17" }] },
      observations: ["satisfied", merged ? "satisfied" : "pending"], satisfied: merged, timed_out: false,
    },
  }))
  const capture = async (label: string, state: string) => {
    const status = panel.getByRole("status", { name: "Progress and delivery" })
    await expect(status).toHaveText(label)
    await expect(status.locator('svg[aria-hidden="true"]')).toBeVisible()
    expect(await status.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await info.attach("delivery-" + state, { body: await panel.screenshot(), contentType: "image/png" })
    return status.locator("svg").getAttribute("class")
  }
  const open = await capture("Run ended with requirements still open", "open")
  merged = true
  await panel.getByRole("button", { name: "Refresh", exact: true }).click()
  const verified = await capture("Delivery verified", "verified")
  expect(open).not.toEqual(verified)
  expect(observation.pageErrors).toEqual([])
})

test("delivery handoff keeps the target environment when deployment confirmation changes", async ({ page }, info) => {
  let confirmed = true
  const finishedAt = "2026-12-12T18:00:00.123+08:00"
  const { panel, observation } = await openDeliveryInspector(page, () => {
    const receipt = {
      request: { delivery: true, delivery_task: "release", repository: "org/orchard", head: "a".repeat(40),
        delivery_v3: { id: "deploy", revision: 1, source: { provider: "gitlab", instance: "gitlab.com",
          project_id: 72, environment_id: 81 } },
        conditions: [{ kind: "deployment_succeeded", target: "38" }] },
      observations: [confirmed ? "satisfied" : "unavailable"], satisfied: confirmed, timed_out: false,
      evidence: { "0": { deployment: { jobId: 25, finishedAt } } },
    }
    return { next_action: confirmed ? "none" : "verify_evidence",
      delivery_status: confirmed ? "verified" : "awaiting_evidence", delivery: receipt, delivery_targets: [receipt] }
  })
  const handoff = panel.locator("[data-delivery-handoff]")
  await handoff.locator("summary").click()
  const checklist = handoff.getByRole("textbox", { name: "Delivery handoff checklist" })
  await expect(checklist).toHaveValue(/Environment #81 · Job #25 · Finished /)
  expect(await checklist.inputValue()).toContain(finishedAt)
  await info.attach("deployment-handoff", { body: await handoff.screenshot(), contentType: "image/png" })
  confirmed = false
  await panel.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(panel.getByRole("status", { name: "Progress and delivery" })).toHaveText("Waiting for delivery evidence")
  await handoff.locator("summary").click()
  await expect(checklist).toHaveValue(/Recorded deployment success · Unconfirmed/)
  await expect(checklist).not.toHaveValue(/Job #25|Finished/)
  await expect(checklist).toHaveValue(/Environment #81/)
  await expect(panel.getByText(/Environment #81 · Job #25/)).toBeVisible()
  expect(observation.pageErrors).toEqual([])
})

test("the handoff distinguishes confirmed checks from an unfinished task", async ({ page }, info) => {
  let complete = false
  const { panel, observation } = await openDeliveryInspector(page, () => {
    const targets = ["build", "test"].map(id => ({
      request: { delivery: true, delivery_task: "ship",
        delivery_v3: { id, revision: 1, source: { provider: "host" } },
        conditions: [{ kind: "process_succeeded", target: id }] },
      observations: ["satisfied"], satisfied: true, timed_out: false,
    }))
    return {
      next_action: complete ? "none" : "verify_evidence",
      delivery_status: complete ? "verified" : "completed_with_open_loops",
      delivery: targets[1], delivery_targets: targets, pending_delivery_tasks: complete ? undefined : ["ship"],
    }
  })
  const status = panel.getByRole("status", { name: "Progress and delivery" })
  await expect(status).toContainText("Task ship is still open")
  const handoff = panel.locator("[data-delivery-handoff]")
  await handoff.locator("summary").click()
  const checklist = handoff.getByRole("textbox", { name: "Delivery handoff checklist" })
  await expect(checklist).toHaveValue(/\[ \] Task ship is still open/)
  expect((await checklist.inputValue()).match(/\[x\] Command success · Confirmed/g)).toHaveLength(2)
  await info.attach("unfinished-task", { body: await panel.screenshot(), contentType: "image/png" })
  complete = true
  await panel.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(status).toHaveText("Delivery verified")
  await handoff.locator("summary").click()
  await expect(checklist).not.toHaveValue(/\[ \]/)
  expect((await checklist.inputValue()).match(/\[x\]/g)).toHaveLength(2)
  expect(observation.pageErrors).toEqual([])
})
