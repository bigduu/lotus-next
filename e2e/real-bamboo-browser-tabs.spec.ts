import { workbenchPanel } from "./support/workbench.js"
import { openClosedBrowserExplicitlyClean } from "./support/browserProfile.js"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { promisify } from "node:util"
import { readFile } from "node:fs/promises"
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test"

const execFileAsync = promisify(execFile)
const fixtureOrigin = "http://127.0.0.1:18080"
const fixtureUrl = (tab: "alpha" | "beta" | "popup") => `${fixtureOrigin}/browser-tabs-fixture?tab=${tab}`

type BrowserState = {
  page_epoch: number
  active_tab_id: string
  url: string
  tabs: Array<{ tab_id: string; url: string; title: string; active: boolean }>
}

const requiredEnv = (name: string): string => {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`Missing real Bamboo environment: ${name}`)
  return value
}

const browserPath = (sessionId: string) => `/api/v1/browser/sessions/${encodeURIComponent(sessionId)}`

const setTestSessionAutoPermission = async (baseUrl: string, sessionId: string) => {
  const url = new URL(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, baseUrl)
  const before = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) })
  expect(before.status).toBe(200)
  const prior = await before.json() as { session: { id: string; permission_mode: string } }
  expect(prior.session).toMatchObject({ id: sessionId, permission_mode: "default" })
  const etag = before.headers.get("etag")
  expect(etag).toMatch(/^"\d+"$/)

  // This isolated acceptance session has no interactive approval UI for the
  // model's browser click below. Keep the product's default untouched.
  const changed = await fetch(url, {
    method: "PATCH",
    headers: { "content-type": "application/json", "if-match": etag! },
    body: JSON.stringify({ permission_mode: "auto" }),
    cache: "no-store",
    signal: AbortSignal.timeout(5_000),
  })
  expect(changed.status).toBe(200)
  const written = await changed.json() as { session: { id: string; permission_mode: string } }
  expect(written.session).toMatchObject({ id: sessionId, permission_mode: "auto" })

  const readBack = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(5_000) })
  expect(readBack.status).toBe(200)
  const persisted = await readBack.json() as { session: { id: string; permission_mode: string } }
  expect(persisted.session).toMatchObject({ id: sessionId, permission_mode: "auto" })
}

const readState = async (baseUrl: string, sessionId: string): Promise<BrowserState> => {
  const response = await fetch(new URL(browserPath(sessionId), baseUrl), { signal: AbortSignal.timeout(5_000) })
  expect(response.status).toBe(200)
  const state = await response.json() as BrowserState
  expect(typeof state.active_tab_id).toBe("string")
  expect(state.tabs.filter((tab) => tab.active).map((tab) => tab.tab_id)).toEqual([state.active_tab_id])
  return state
}

const readSettledState = async (baseUrl: string, sessionId: string, url: string): Promise<BrowserState> => {
  let settled: BrowserState | null = null
  await expect.poll(async () => {
    const before = await readState(baseUrl, sessionId)
    await new Promise((resolve) => setTimeout(resolve, 250))
    const after = await readState(baseUrl, sessionId)
    if (after.url !== url || before.page_epoch !== after.page_epoch || before.active_tab_id !== after.active_tab_id) return false
    settled = after
    return true
  }).toBe(true)
  return settled!
}

const assertActiveReads = async (baseUrl: string, sessionId: string, expected: BrowserState, title: string) => {
  const path = browserPath(sessionId)
  const domResponse = await fetch(new URL(`${path}/dom`, baseUrl), { signal: AbortSignal.timeout(10_000) })
  expect(domResponse.status).toBe(200)
  const dom = await domResponse.json() as { page_epoch: number; active_tab_id: string; url: string; snapshot: string }
  expect(dom).toMatchObject({ page_epoch: expected.page_epoch, active_tab_id: expected.active_tab_id, url: expected.url })
  expect(dom.snapshot).toContain(title)

  const screenshotResponse = await fetch(new URL(`${path}/screenshot`, baseUrl), { signal: AbortSignal.timeout(10_000) })
  expect(screenshotResponse.status).toBe(200)
  expect(screenshotResponse.headers.get("x-tab-id")).toBe(expected.active_tab_id)
  expect(screenshotResponse.headers.get("x-page-epoch")).toBe(String(expected.page_epoch))
  const screenshot = Buffer.from(await screenshotResponse.arrayBuffer())
  expect(screenshot.length).toBeGreaterThan(1_000)
  expect(screenshot.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))

  await expect.poll(async () => {
    const response = await fetch(new URL(`${path}/frame?after=0&wait_ms=250`, baseUrl), { signal: AbortSignal.timeout(5_000) })
    await response.arrayBuffer()
    return {
      status: response.status,
      tab: response.headers.get("x-tab-id"),
      epoch: response.headers.get("x-page-epoch"),
    }
  }).toEqual({ status: 200, tab: expected.active_tab_id, epoch: String(expected.page_epoch) })
  return screenshot
}

const requestPopupThroughAgent = async (page: Page, baseUrl: string, sessionId: string, epoch: number) => {
  await page.getByRole("textbox", { name: "消息", exact: true })
    .fill(`${requiredEnv("LOTUS_REAL_USER_MARKER")}:browser-popup`)
  await page.getByRole("button", { name: "发送消息", exact: true }).click()

  await expect.poll(async () => {
    const response = await fetch(new URL(`/api/v1/sessions/${encodeURIComponent(sessionId)}/history`, baseUrl), {
      signal: AbortSignal.timeout(5_000),
    })
    expect(response.status).toBe(200)
    const history = await response.json() as { messages?: Array<{
      role?: string
      content?: string
      tool_call_id?: string
      tool_success?: boolean
      tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>
    }> }
    const messages = history.messages ?? []
    const calls = messages.flatMap((message) => message.role === "assistant" ? message.tool_calls ?? [] : [])
    const click = calls.find((call) => call.id === "call_lotus_browser_click_e2e")
    return {
      discovered: calls.some((call) => call.id === "call_lotus_browser_discovery_e2e" && call.function.name === "discover_capabilities"),
      snapped: calls.some((call) => call.id === "call_lotus_browser_snapshot_e2e" && call.function.name === "browser"),
      clickName: click?.function.name,
      clickArgs: click ? JSON.parse(click.function.arguments) as Record<string, unknown> : null,
      clickSucceeded: messages.some((message) => message.role === "tool" &&
        message.tool_call_id === "call_lotus_browser_click_e2e" && message.tool_success === true),
      completed: messages.some((message) => message.role === "assistant" &&
        message.content === `${requiredEnv("LOTUS_REAL_ASSISTANT_MARKER")}:browser-popup`),
    }
  }).toEqual({
    discovered: true,
    snapped: true,
    clickName: "browser",
    clickArgs: { action: "click", selector: "#popup", expected_epoch: epoch },
    clickSucceeded: true,
    completed: true,
  })
}

const installSessionEntry = async (context: BrowserContext, baseUrl: string, sessionId: string) => {
  await context.addInitScript(({ origin, selectedSessionId }) => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.removeItem("copilot_backend_base_url")
    localStorage.setItem("lotus_next_backend_endpoint_v1", origin)
    localStorage.setItem("lotus_next_last_session", selectedSessionId)
  }, { origin: new URL(baseUrl).origin, selectedSessionId: sessionId })
}

const assertBundledBrowserRuntime = async (testInfo: TestInfo) => {
  const containerId = requiredEnv("LOTUS_REAL_BAMBOO_CONTAINER_ID")
  const probe = `const fs=require('node:fs');const crypto=require('node:crypto');const p=require('/usr/local/libexec/bamboo-browser/node_modules/playwright-core');const meta=require('/usr/local/libexec/bamboo-browser/node_modules/playwright-core/package.json');const browsers=require('/usr/local/libexec/bamboo-browser/node_modules/playwright-core/browsers.json').browsers;const shell=browsers.find(b=>b.name==='chromium-headless-shell');const host=process.env.BAMBOO_BROWSER_HOST_SCRIPT;fs.accessSync(host,fs.constants.R_OK);const hostSha256=crypto.createHash('sha256').update(fs.readFileSync(host)).digest('hex');fs.accessSync('/opt/ms-playwright/chromium_headless_shell-'+shell.revision,fs.constants.R_OK|fs.constants.X_OK);(async()=>{const browser=await p.chromium.launch({headless:true});const version=browser.version();await browser.close();process.stdout.write(JSON.stringify({node:process.version,playwright:meta.version,chromium:version,revision:shell.revision,host,hostSha256}));})().catch(e=>{console.error(e);process.exitCode=1})`
  const { stdout } = await execFileAsync("docker", ["exec", "--user", "10001", containerId, "/usr/local/bin/node", "-e", probe], { timeout: 20_000 })
  const runtime = JSON.parse(stdout) as { node: string; playwright: string; chromium: string; revision: string; host: string; hostSha256: string }
  expect(runtime).toEqual({
    node: "v24.21.0",
    playwright: "1.62.1",
    chromium: "151.0.7922.34",
    revision: "1234",
    host: "/usr/local/libexec/bamboo-browser/host.cjs",
    hostSha256: requiredEnv("LOTUS_REAL_BAMBOO_HOST_SHA256"),
  })
  await testInfo.attach("bundled-browser-runtime", { body: JSON.stringify({ ...runtime, binaryRevision: requiredEnv("LOTUS_REAL_BAMBOO_REVISION"), hostRevision: requiredEnv("LOTUS_REAL_BAMBOO_HOST_REVISION") }, null, 2), contentType: "application/json" })
}

const exerciseSurface = async (
  browser: Browser,
  testInfo: TestInfo,
  sessionId: string,
) => {
  const baseUrl = requiredEnv("LOTUS_REAL_BAMBOO_BASE_URL")
  await setTestSessionAutoPermission(baseUrl, sessionId)
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    colorScheme: "dark",
    locale: "zh-CN",
    acceptDownloads: true,
  })
  try {
    await installSessionEntry(context, baseUrl, sessionId)
    const page: Page = await context.newPage()
    await page.goto(baseUrl, { waitUntil: "domcontentloaded" })
    await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeVisible()
    await page.getByRole("button", { name: "打开侧边面板" }).click()
    const panel = workbenchPanel(page)
    await panel.getByRole("button", { name: /浏览器.*输入网址后打开/ }).click()
    const pane = panel.getByRole("region", { name: "内置浏览器" })
    await openClosedBrowserExplicitlyClean(page, pane, sessionId)
    const address = pane.getByRole("textbox", { name: "网页地址" })
    const picture = pane.getByAltText("网页画面")
    await expect(pane.getByRole("heading", { name: "还没有打开网页", exact: true })).toBeVisible()
    await expect(panel.getByRole("tab", { name: /浏览器标签页/ })).toHaveCount(0)
    await address.fill(fixtureUrl("alpha"))
    await pane.getByRole("button", { name: "打开", exact: true }).click()
    await expect(picture).toBeVisible()
    await expect(address).toHaveValue(fixtureUrl("alpha"))
    const alpha = await readSettledState(baseUrl, sessionId, fixtureUrl("alpha"))
    expect(alpha.url).toBe(fixtureUrl("alpha"))
    expect(alpha.tabs).toHaveLength(1)
    const alphaScreenshot = await assertActiveReads(baseUrl, sessionId, alpha, "Alpha fixture")
    const alphaFrameUrl = await picture.getAttribute("src")

    await panel.getByRole("button", { name: "打开工作面板标签页" }).click()
    await page.getByRole("menuitem", { name: "浏览器" }).click()
    await expect(pane.getByText("打开新网页")).toBeVisible()
    await address.fill(fixtureUrl("beta"))
    await pane.getByRole("button", { name: "打开", exact: true }).click()
    await expect(panel.getByRole("tab", { name: /浏览器标签页 2/ })).toHaveAttribute("aria-selected", "true")
    await expect(address).toHaveValue(fixtureUrl("beta"))
    const beta = await readSettledState(baseUrl, sessionId, fixtureUrl("beta"))
    expect(beta.tabs).toHaveLength(2)
    expect(beta.active_tab_id).not.toBe(alpha.active_tab_id)
    const betaScreenshot = await assertActiveReads(baseUrl, sessionId, beta, "Beta fixture")
    expect(betaScreenshot).not.toEqual(alphaScreenshot)
    await expect.poll(() => picture.getAttribute("src")).not.toBe(alphaFrameUrl)

    await pane.getByRole("button", { name: "浏览器工具" }).click()
    await pane.getByRole("button", { name: "查看 DOM" }).click()
    await expect(pane.getByLabel("DOM 快照", { exact: true })).toContainText("Beta fixture")
    await panel.getByRole("tab", { name: "浏览器标签页 1：Alpha fixture" }).click()
    await expect(address).toHaveValue(fixtureUrl("alpha"))
    await expect(pane.getByLabel("DOM 快照", { exact: true })).toHaveCount(0)
    const switched = await readSettledState(baseUrl, sessionId, fixtureUrl("alpha"))
    expect(switched.active_tab_id).toBe(alpha.active_tab_id)
    await assertActiveReads(baseUrl, sessionId, switched, "Alpha fixture")

    await pane.getByRole("button", { name: "浏览器工具" }).click()
    await pane.getByRole("button", { name: "查看 DOM" }).click()
    await expect(pane.getByLabel("DOM 快照", { exact: true })).toContainText("Alpha fixture")
    await requestPopupThroughAgent(page, baseUrl, sessionId, switched.page_epoch)
    await expect(pane.getByLabel("DOM 快照", { exact: true })).toHaveCount(0)
    await expect(panel.getByRole("tab", { name: "浏览器标签页 3：Popup fixture" })).toHaveAttribute("aria-selected", "true")
    await expect(address).toHaveValue(fixtureUrl("popup"))
    const popup = await readSettledState(baseUrl, sessionId, fixtureUrl("popup"))
    expect(popup.tabs).toHaveLength(3)
    expect(popup.active_tab_id).not.toBe(switched.active_tab_id)
    const popupScreenshot = await assertActiveReads(baseUrl, sessionId, popup, "Popup fixture")
    await expect(picture).toBeVisible()

    const downloadPromise = page.waitForEvent("download")
    await pane.getByRole("button", { name: "浏览器工具" }).click()
    await pane.getByRole("button", { name: "保存网页截图" }).click()
    const download = await downloadPromise
    const savedJpeg = await readFile(await download.path())
    expect(savedJpeg).toEqual(popupScreenshot)
    const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
    await testInfo.attach("saved-jpeg-byte-equality", {
      body: JSON.stringify({
        expected_bytes: popupScreenshot.length,
        saved_bytes: savedJpeg.length,
        expected_sha256: sha256(popupScreenshot),
        saved_sha256: sha256(savedJpeg),
      }, null, 2),
      contentType: "application/json",
    })
    await expect(picture).toBeVisible()
    await testInfo.attach("real-bamboo-tabs-desktop", { body: await page.screenshot(), contentType: "image/png" })

    await panel.getByRole("button", { name: "关闭浏览器标签页 3：Popup fixture" }).click()
    await expect(panel.getByRole("tab", { name: "浏览器标签页 2：Beta fixture" })).toHaveAttribute("aria-selected", "true")
    await panel.getByRole("button", { name: "关闭浏览器标签页 2：Beta fixture" }).click()
    await expect(panel.getByRole("tab", { name: "浏览器标签页 1：Alpha fixture" })).toHaveAttribute("aria-selected", "true")
    const remaining = await readState(baseUrl, sessionId)
    expect(remaining.tabs).toHaveLength(1)
    expect(remaining.active_tab_id).toBe(alpha.active_tab_id)
    await panel.getByRole("button", { name: "关闭浏览器标签页 1：Alpha fixture" }).click()
    await expect(panel.getByRole("tab", { name: /浏览器标签页/ })).toHaveCount(0)
    await expect(panel.getByText("还没有打开内容")).toBeVisible()
    const emptyResponse = await fetch(new URL(browserPath(sessionId), baseUrl), { signal: AbortSignal.timeout(5_000) })
    expect(emptyResponse.status).toBe(200)
    const empty = await emptyResponse.json() as { active_tab_id: string | null; tabs: unknown[] }
    expect(empty).toMatchObject({ active_tab_id: null, tabs: [] })
  } finally {
    await context.close()
  }
}

test("real Bamboo shared browser tabs stay aligned across human and model control on desktop", async ({ browser }, testInfo) => {
  await assertBundledBrowserRuntime(testInfo)
  await exerciseSurface(browser, testInfo, requiredEnv("LOTUS_REAL_BAMBOO_UI_SESSION_ID"))
})
