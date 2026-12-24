import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const root = "/work/Design"
const name = "春季发布方案.docx"
const path = root + "/docs/" + name
const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>评审稿 &amp; 计划</w:t></w:r></w:p><w:p><w:r><w:t>正式发布 3 月 24 日</w:t></w:r></w:p></w:body></w:document>'
const mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"

async function setup(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_ui_locale_v1", "en-US")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  const observation = await installArtifactRuntime(page, standaloneScenario, [], {
    sessionWorkspacePath: root, bootstrapRequestState: "local_bypass", bootstrapCapabilities: ["sessions.file_preview.v1"],
  })
  const previews: string[] = []
  const sends: string[] = []
  await page.route("**/api/v1/workspace/files", route => {
    const request = route.request().postDataJSON()
    const files = request.path === root + "/docs" ? [path, root + "/docs/notes.doc"] : request.max_depth ? [path, root + "/README.md"] : [root + "/README.md"]
    return route.fulfill({ json: files.map(p => ({ path: p, name: p.split("/").at(-1), is_directory: false })) })
  })
  await page.route("**/api/v1/workspace/browse-folder", route => {
    const current = route.request().postDataJSON().path ?? root
    return route.fulfill({ json: { current_path: current, parent_path: current === root ? null : root,
      folders: current === root ? [{ name: "docs", path: root + "/docs" }] : [] } })
  })
  await page.route("**/api/v1/sessions/*/file-preview", route => {
    previews.push(route.request().postDataJSON().path)
    return previews.at(-1)?.endsWith(".docx") ? route.fulfill({ contentType: mime, body: xml }) : route.fulfill({ status: 415 })
  })
  await page.route("**/api/v1/chat", route => {
    sends.push(route.request().postDataJSON().message)
    return route.fulfill({json: {session_id: "all-surface-session", status: "started"}})
  })
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
  const editor = page.locator("#lotus-message-input")
  const panel = page.locator("[data-file-picker]")
  const open = async () => {
    const more = page.getByRole("button", { name: "More", exact: true })
    if (await more.isVisible()) await more.click()
    await page.getByRole("button", { name: "Add files", exact: true }).click()
    await expect(panel).toBeVisible()
  }
  return { open, editor, panel, previews, sends, observation }
}

test("quick search previews Word on request and inserts a single reference at the caret", async ({page}, info) => {
  const { open, editor, panel, previews, sends, observation } = await setup(page)
  await editor.fill("Review")
  await editor.press("End")
  await open()
  await panel.getByRole("searchbox").fill("春季")
  await expect(panel.getByText(name, {exact:true})).toBeVisible()
  expect(previews).toEqual([])
  await panel.getByRole("button", {name:"Preview " + name, exact:true}).click()
  await expect(panel).toContainText("评审稿 & 计划")
  await expect(panel).toContainText("正式发布 3 月 24 日")
  expect(previews).toEqual([path])
  await info.attach("Word preview", {body:await page.screenshot(),contentType:"image/png"})
  await panel.getByRole("button", {name:"Reference file", exact:true}).click()
  await expect(panel).toHaveCount(0)
  await expect(editor.locator('[data-type="mention"]')).toHaveText("@docs/" + name)
  await expect(editor).toBeFocused()
  await open()
  await expect(panel.getByText("Recently referenced")).toBeVisible()
  await page.keyboard.press("Escape")
  expect(sends).toEqual([])
  await editor.press("Enter")
  await expect.poll(() => sends).toEqual(["Review @docs/" + name])
  expect(observation.pageErrors).toEqual([])
})

test("browse folders, filter and confirm multiple references even when preview is unavailable", async ({page}, info) => {
  const { open, editor, panel, sends } = await setup(page)
  await open()
  await panel.getByRole("button",{name:"Browse folders"}).click()
  await panel.getByText("docs",{exact:true}).click()
  await panel.getByRole("combobox").selectOption("word")
  await panel.getByText(name,{exact:true}).click()
  await panel.getByText("notes.doc",{exact:true}).click()
  await info.attach("Choose files", {body:await page.screenshot(),contentType:"image/png"})
  await panel.getByRole("button",{name:"Preview notes.doc"}).click()
  await expect(panel.getByRole("alert")).toContainText("cannot be previewed")
  await panel.getByRole("button",{name:"Back",exact:true}).click()
  await panel.getByRole("button",{name:"Reference selected (2)"}).click()
  await expect(editor.locator('[data-type="mention"]')).toHaveText(["@docs/"+name,"@docs/notes.doc"])
  expect(sends).toEqual([])
})

test("Bodhi opens an unfiltered native chooser and previews only a requested local file", async ({page}) => {
  const local = "/Users/test/Downloads/" + name
  const operations: unknown[] = []
  await page.exposeFunction("recordFileOperation", (data: unknown) => operations.push(data))
  await page.addInitScript(({port, local, mime, base64}) => {
    const record = (window as unknown as {recordFileOperation: (data: unknown) => Promise<void>}).recordFileOperation
    let cancel = true
    Object.assign(window, {
      __BAMBOO_BACKEND_PORT__: port,
      __TAURI_INTERNALS__: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback() { return 1 },
        async invoke(command: string, args: { options: unknown; path: string }) {
          if (command === "plugin:dialog|open") {
            await record(args.options)
            if (cancel) { cancel = false; return null }
            return [local]
          }
          if (command === "read_picked_file_preview") {
            await record(args.path)
            return { mime, base64 }
          }
          return null
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
    })
  }, {port: Number(new URL(standaloneScenario.origin).port), local, mime, base64: Buffer.from(xml).toString("base64")})
  const { open, editor, panel, sends, previews } = await setup(page)
  await open()
  const choose = panel.getByRole("button", { name: "Choose from computer" })
  await choose.click()
  await expect.poll(() => operations).toEqual([{ multiple: true, directory: false }])
  await expect(editor).toHaveText("")
  await choose.click()
  await expect(panel.getByText(local)).toBeVisible()
  expect(operations).toHaveLength(2)
  await panel.getByRole("button", { name: "Preview " + name, exact: true }).click()
  await expect(panel).toContainText("评审稿 & 计划")
  expect(operations.slice(2)).toEqual([local])
  await panel.getByRole("button", { name: "Reference selected (1)" }).click()
  await expect(editor.locator('[data-type="mention"]')).toHaveText("@" + local)
  expect(previews).toEqual([])
  expect(sends).toEqual([])
})
