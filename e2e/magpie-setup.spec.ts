import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"
import { selectSettingsCategory } from "./support/settingsNavigation.js"

async function sidebarAction(page: Page, name: string) {
  const open = page.getByRole("button", { name, exact: true })
  await open.waitFor({ state: "attached" })
  const bounds = await open.boundingBox()
  if (!bounds || bounds.x < 0 || bounds.x + bounds.width > (page.viewportSize()?.width ?? Infinity)) {
    await page.getByRole("button", { name: "Menu", exact: true }).click()
  }
  await open.click()
}

async function openProviderSettings(page: Page) {
  await page.goto(standaloneScenario.entryUrl)
  await sidebarAction(page, "System Settings")
  const settings = page.getByRole("main", { name: "System Settings", exact: true })
  await selectSettingsCategory(settings, "providers", "Provider")
  return settings
}

for (const supported of [true, false]) {
  test(`Magpie review is explicit and compatible with ${supported ? "new" : "legacy"} Bamboo Hosts`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "en-US")
    })
    await installArtifactRuntime(page, standaloneScenario, [], {
      bootstrapCapabilities: supported ? ["magpie.handoff.v1"] : [],
      providerInstancesResponse: supported ? {
        default_provider_instance_id: null, instances: [], defaults: null, features: { provider_model_ref: true },
      } : undefined,
    })
    const read: string[] = []
    const writes: unknown[] = []
    const model = "fixture/model"
    const digest = "c".repeat(64)
    if (supported) {
      // First-run Host allowing model setup in app, exactly as current Bamboo.
      await page.route("**/api/v1/bamboo/setup/status", (route) =>
        route.fulfill({ json: { is_complete: false, model_setup_in_app: true, message: "" } }))
    }
    await page.route("**/api/v1/bamboo/settings/magpie/handoff", (route) => {
      read.push(route.request().method())
      return route.fulfill({ json: {
        available: true, model, gateway: "http://127.0.0.1:3425", handoff_digest: digest,
        host_incarnation: "fixture-generation", provider_revision: 6, native_protocols: ["chat", "responses"],
      } })
    })
    await page.route("**/api/v1/bamboo/settings/magpie/handoff/apply", (route) => {
      writes.push(route.request().postDataJSON())
      return route.fulfill({ json: { revision: 7, provider_instance_id: "magpie-fixture", chat_binding: "not_requested" } })
    })
    const settings = await openProviderSettings(page)
    const review = settings.getByRole("button", { name: "Review Magpie selection" })
    if (!supported) {
      await expect(review).toHaveCount(0)
      expect(read).toEqual([])
      expect(writes).toEqual([])
      return
    }
    expect(writes).toEqual([])
    await review.click()
    await expect(settings.getByText(`Model: ${model}`)).toBeVisible()
    const apply = settings.getByRole("button", { name: "Apply Magpie setup" })
    await expect(apply).toBeDisabled()
    const protocol = settings.getByLabel("Request protocol")
    await protocol.selectOption("gemini")
    const consent = settings.getByLabel("Allow Magpie to translate requests for this protocol")
    await expect(consent).not.toBeChecked()
    await expect(apply).toBeDisabled()
    await consent.check()
    await expect(settings.getByLabel("Use this provider as the default for chat")).not.toBeChecked()
    expect(writes).toEqual([])
    await apply.click()
    await expect(settings.getByText("Magpie provider saved. The chat default did not change.")).toBeVisible()
    expect(read.every(method => method === "GET")).toBe(true)
    expect(read.length).toBeGreaterThan(0)
    expect(writes).toEqual([{
      host_incarnation: "fixture-generation", expected_revision: 6, handoff_digest: digest,
      protocol: "gemini", use_for_chat: false, allow_translation: true,
    }])
  })
}

test("home announces model selection and invalidates the review when Magpie changes or turns off", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["magpie.handoff.v1"],
    providerInstancesResponse: { default_provider_instance_id: null, instances: [], defaults: null, features: {} },
  })
  await page.route("**/api/v1/bamboo/setup/status", (route) =>
    route.fulfill({ json: { is_complete: false, model_setup_in_app: true, message: "" } }))
  const writes: unknown[] = []
  const a = { model: "fixture/first", handoff_digest: "a".repeat(64) }
  const b = { model: "fixture/next", handoff_digest: "b".repeat(64) }
  let picked: typeof a | undefined
  let active = false
  let removals = 0
  await page.route("**/api/v1/bamboo/settings/magpie/handoff", (route) => route.fulfill({
    json: {
      available: !!picked, gateway: "http://127.0.0.1:3425",
      host_incarnation: "fixture-generation", provider_revision: 6,
      native_protocols: ["responses"], ...picked,
      ...(active ? { active_provider_instance_id: "magpie-existing" } : {}),
    },
  }))
  await page.route("**/api/v1/bamboo/settings/magpie/handoff/apply", (route) => {
    writes.push(route.request().postDataJSON())
    return route.fulfill({ json: { revision: 7, provider_instance_id: "magpie-fixture", chat_binding: "bound" } })
  })
  await page.route("**/api/v1/bamboo/settings/magpie/handoff/disconnect", (route) => {
    removals += 1
    active = false
    return route.fulfill({ json: { revision: 7, provider_instance_id: "magpie-existing", chat_binding: "restored", may_still_route: true } })
  })
  await page.goto(standaloneScenario.entryUrl)
  const entry = page.getByRole("button", { name: "Review Magpie selection" })
  const shell = page.locator('[data-slot="chat-shell"]')
  await expect(shell).toBeVisible()
  const beforeNotice = await shell.boundingBox()
  picked = a
  await expect(page.getByText(/Magpie selected fixture\/first/)).toBeVisible()
  expect(await shell.boundingBox()).toEqual(beforeNotice)
  await entry.click()
  const dialog = page.getByRole("dialog", { name: "Review Magpie selection" })
  await expect(dialog.getByText("Model: fixture/first")).toBeVisible()
  await expect(dialog).toHaveCSS("overflow-y", "auto")
  expect(await dialog.evaluate((element) => {
    const style = getComputedStyle(element)
    const maxHeightRatio = Number.parseFloat(style.maxHeight) / window.innerHeight
    return Math.round(maxHeightRatio * 100)
  })).toBe(page.viewportSize()!.width < 640 ? 90 : 85)
  const apply = dialog.getByRole("button", { name: "Apply Magpie setup" })
  await expect(apply).toBeEnabled()
  picked = b
  await expect(dialog.getByRole("alert")).toHaveText("The host or selection changed. Review again before applying.")
  await expect(apply).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText(/Magpie selected fixture\/next/)).toBeVisible()
  expect(writes).toEqual([])
  await entry.click()
  await expect(dialog.getByText("Model: fixture/next")).toBeVisible()
  picked = undefined
  await expect(apply).toHaveCount(0)
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(entry).toHaveCount(0)
  expect(writes).toEqual([])
  active = true
  await page.getByRole("button", { name: "Review Magpie removal" }).click()
  const removal = page.getByRole("dialog", { name: "Review Magpie removal" })
  await removal.getByRole("button", { name: "Remove Magpie’s default chat binding" }).click()
  expect(removals).toBe(0)
  await removal.getByRole("button", { name: "Confirm removal" }).click()
  await expect(removal.getByText("Magpie is no longer the default for new chats.")).toBeVisible()
  expect(removals).toBe(1)
})

test("a Host-followed change updates settings and a fresh chat without another approval or write", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  await installArtifactRuntime(page, standaloneScenario, [], { bootstrapCapabilities: ["magpie.handoff.v1"] })
  const previous = { provider: "magpie-old", model: "model-a" }
  const next = { provider: "magpie-new", model: "model-b" }
  const writes: string[] = []
  const chats: unknown[] = []
  let stage: "old" | "pending" | "new" = "old"
  const current = () => stage === "new" ? next : previous
  const poll = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
    default_provider_instance_id: previous.provider,
    instances: (stage === "new" ? [previous, next] : [previous]).map(({ provider, model }) => ({
      id: provider, type: "openai", label: "Magpie", enabled: true, config: { model },
    })),
    defaults: { chat: current() }, features: { provider_model_ref: true },
  } }))
  await page.route("**/api/v1/bamboo/settings/magpie/handoff**", (route) => {
    if (route.request().method() !== "GET") writes.push(route.request().url())
    return route.fulfill({ json: {
      available: true, model: stage === "old" ? previous.model : next.model,
      gateway: "http://127.0.0.1:3425", native_protocols: ["chat"],
      handoff_digest: (stage === "old" ? "a" : "b").repeat(64),
      host_incarnation: "fixture-generation", provider_revision: stage === "new" ? 8 : 7,
      follow_supported: true, following: true, follow_pending: stage === "pending", reviewed: stage !== "pending",
      active_provider_instance_id: current().provider,
    } })
  })
  await page.route("**/api/v1/chat", (route) => {
    chats.push(route.request().postDataJSON())
    return route.fulfill({ json: { session_id: "magpie-follow-session", status: "started" } })
  })
  const settings = await openProviderSettings(page)
  const setup = settings.getByRole("region", { name: "Set up Magpie" })
  await expect(setup.getByText("Model: model-a")).toBeVisible()
  stage = "pending"
  await poll()
  await expect(setup.getByText(/checking the new Magpie selection/)).toBeVisible()
  await expect(setup.getByRole("button", { name: "Apply Magpie setup" })).toHaveCount(0)
  await expect(setup.getByRole("button", { name: /Stop following Magpie/ })).toBeVisible()
  await settings.getByRole("button", { name: "Back to chat", exact: true }).click()
  // The restored session keeps its own explicit model.
  await expect(page.getByTestId("model-effort-picker")).toContainText("fixture-model")
  await sidebarAction(page, "New Session")
  await expect(page.getByTestId("model-effort-picker")).toContainText("model-a")
  await expect(page.getByRole("button", { name: "Review Magpie selection" })).toHaveCount(0)
  stage = "new"
  await poll()
  await expect(page.getByTestId("model-effort-picker")).toContainText("model-b")
  await expect(page.getByRole("button", { name: "Review Magpie selection" })).toHaveCount(0)
  await page.getByRole("textbox", { name: "Messages", exact: true }).fill("Use the new default")
  await page.getByRole("button", { name: "Send message", exact: true }).click()
  await expect.poll(() => chats.length).toBe(1)
  expect(chats[0]).toMatchObject({ model: next.model, model_ref: next })
  expect(writes).toEqual([])
})

test("an open default model input follows Magpie with a saved session and same-name providers", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["magpie.handoff.v1"],
  })
  const previous = { provider: "magpie-previous", model: "sandbox/fixture-alpha" }
  const next = { provider: "magpie-next", model: "sandbox/fixture-beta" }
  const other = { provider: "fixture-provider", model: "fixture-model" }
  let current = previous
  const visible = () => current === next ? [next, previous, other] : [previous, other]
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => route.fulfill({ json: {
    default_provider_instance_id: current.provider,
    instances: visible().map(({ provider, model }) => ({
      id: provider, type: "openai", label: provider === other.provider ? "OpenAI" : "Magpie", enabled: true,
      config: { model, runtime_models: [model] },
    })),
    defaults: { chat: current }, features: { provider_model_ref: true },
  } }))
  await page.route("**/api/v1/bamboo/provider-catalog", (route) => route.fulfill({ json: {
    providers: [], models: visible().map((reference) => ({
      reference, display_name: reference.model, provider_display_name: "Magpie",
      capabilities: { supports_tools: true, supports_vision: false, supports_reasoning: true },
    })),
  } }))
  await page.route("**/api/v1/bamboo/settings/magpie/handoff", (route) => route.fulfill({ json: {
    available: true, model: current.model, gateway: "http://127.0.0.1:3425",
    native_protocols: [current === next ? "responses" : "chat"],
    handoff_digest: (current === next ? "b" : "a").repeat(64),
    host_incarnation: "fixture-generation", provider_revision: current === next ? 8 : 7,
    follow_supported: true, following: true, reviewed: true, active_provider_instance_id: current.provider,
  } }))
  const settings = await openProviderSettings(page)
  const setup = settings.getByRole("region", { name: "Set up Magpie" })
  const input = settings.getByRole("combobox", { name: "Chat (required) model", exact: true })
  const save = settings.getByRole("button", { name: "Save preferences", exact: true })
  await expect(setup.getByText("Model: " + previous.model)).toBeVisible()
  await expect(input).toHaveValue(previous.model)
  await expect(save).toBeHidden()
  current = next
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
  await expect(setup.getByText("Model: " + next.model)).toBeVisible()
  await expect(input).toHaveValue(next.model)
  await expect(save).toBeHidden()
  await expect(settings.locator(".provider-defaults").getByRole("alert")).toHaveCount(0)
  await settings.getByRole("button", { name: "Back to chat", exact: true }).click()
  await expect(page.getByTestId("model-effort-picker")).toContainText(other.model)
  await sidebarAction(page, "New Session")
  await expect(page.getByTestId("model-effort-picker")).toHaveAccessibleName(/sandbox\/fixture-beta/)
  expect(observation.httpRequests.filter(({ method, url }) => method === "POST" &&
    /\/bamboo\/(config|settings\/magpie\/handoff\/.+)$/.test(url))).toEqual([])
  expect(observation.pageErrors).toEqual([])
})

test("a committed home review refreshes the provider store after the dialog closes", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
  })
  const empty = { default_provider_instance_id: null, instances: [], defaults: null, features: {} }
  await installArtifactRuntime(page, standaloneScenario, [], {
    bootstrapCapabilities: ["magpie.handoff.v1"], providerInstancesResponse: empty,
  })
  await page.route("**/api/v1/bamboo/setup/status", (route) =>
    route.fulfill({ json: { is_complete: false, model_setup_in_app: true, message: "" } }))
  let committed = false
  let refreshed = 0
  let started = false
  let finish!: () => void
  const release = new Promise<void>((resolve) => { finish = resolve })
  await page.route("**/api/v1/bamboo/settings/provider-instances", (route) => {
    if (committed) refreshed += 1
    return route.fulfill({ json: empty })
  })
  await page.route("**/api/v1/bamboo/settings/magpie/handoff", (route) => route.fulfill({
    json: {
      available: true, model: "fixture/review", gateway: "http://127.0.0.1:3425",
      handoff_digest: "f".repeat(64), host_incarnation: "fixture-generation",
      provider_revision: 6, native_protocols: ["chat"], reviewed: committed,
    },
  }))
  await page.route("**/api/v1/bamboo/settings/magpie/handoff/apply", async (route) => {
    started = true
    await release
    committed = true
    await route.fulfill({ json: { revision: 7, provider_instance_id: "magpie-fixture", chat_binding: "bound" } })
  })
  await page.goto(standaloneScenario.entryUrl)
  await page.getByRole("button", { name: "Review Magpie selection" }).click()
  const dialog = page.getByRole("dialog", { name: "Review Magpie selection" })
  try {
    await dialog.getByRole("button", { name: "Apply Magpie setup" }).click()
    await expect.poll(() => started).toBe(true)
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(dialog).toHaveCount(0)
  } finally {
    finish()
  }
  await expect.poll(() => refreshed).toBeGreaterThan(0)
})
