import { expect, test, type Locator, type Page } from "@playwright/test"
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
    await expect(editor).toBeVisible()
    const more = page.locator("[data-composer-column]").getByRole("button", { name: "More", exact: true })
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

test("switches slides, shows worksheet values and loads a video without autoplay", async ({page}) => {
  const { open, panel, sends } = await setup(page)
  await page.route("**/api/v1/workspace/files", route => route.fulfill({json:
    ["brief.pptx", "plan.xlsx", "clip.webm"].map(name => ({name, path: root + "/" + name, is_directory:false})),
  }))
  await page.route("**/api/v1/sessions/*/file-preview", route => {
    const file = route.request().postDataJSON().path
    if (file.endsWith(".webm")) return route.fulfill({ contentType:"video/webm", path:"docs/screenshots/fluent-experience/process-progressive-demo.webm" })
    const parts = file.endsWith(".pptx") ? {
      "ppt/presentation.xml": '<presentation xmlns:r="urn:r"><sldId r:id="a"/><sldId r:id="b"/></presentation>',
      "ppt/_rels/presentation.xml.rels": '<rels><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/></rels>',
      "ppt/slides/slide1.xml": "<sld><p><t>Overview</t></p></sld>",
      "ppt/slides/slide2.xml": "<sld><p><t>Schedule</t></p></sld>",
    } : {
      "xl/workbook.xml": '<book xmlns:r="urn:r"><sheet name="Budget" r:id="a"/></book>',
      "xl/_rels/workbook.xml.rels": '<rels><Relationship Id="a" Target="worksheets/sheet1.xml"/></rels>',
      "xl/worksheets/sheet1.xml": '<sheet><row><c t="inlineStr"><is><t>Total</t></is></c><c><v>320</v></c></row></sheet>',
    }
    return route.fulfill({ contentType:"application/vnd.lotus.office+json", body: JSON.stringify(parts) })
  })
  await open()
  const preview = (file: string) => panel.getByRole("button", {name:"Preview " + file, exact:true}).click()
  const back = panel.getByRole("button", {name:"Back", exact:true})
  await preview("brief.pptx")
  await expect(panel).toContainText("Overview")
  await panel.getByRole("combobox").selectOption("1")
  await expect(panel).toContainText("Schedule")
  await back.click()
  await preview("plan.xlsx")
  await expect(panel.getByRole("cell")).toHaveText(["Total","320"])
  await back.click()
  await preview("clip.webm")
  const video = panel.locator("video")
  await expect(video).toHaveJSProperty("controls", true)
  await expect.poll(() => video.evaluate(el => (el as HTMLVideoElement).videoWidth)).toBeGreaterThan(0)
  await expect(video).toHaveJSProperty("paused", true)
  expect(sends).toEqual([])
})

test("keyboard folder navigation keeps focus and Back preserves a pending reference", async ({page}, info) => {
  const {open, editor, panel, sends, observation} = await setup(page)
  await editor.fill("Keep draft")
  await open()
  const search = panel.getByRole("searchbox")
  await panel.getByRole("button",{name:"Browse folders"}).focus()
  await page.keyboard.press("Enter")
  await expect(panel.getByText("docs",{exact:true})).toBeVisible()
  await expect(search).toBeFocused()
  await page.keyboard.type("docs")
  await expect(search).toHaveValue("docs")
  // Pointer navigation must retain a focus target without focusing an input.
  const docs = panel.getByText("docs",{exact:true})
  if (info.project.name === "phone-chromium" || info.project.name === "tablet-chromium") await docs.tap()
  else await docs.click()
  await expect(panel.getByText(name,{exact:true})).toBeVisible()
  await expect(panel.getByRole("button",{name:"Back",exact:true})).toBeFocused()
  await panel.getByText(name,{exact:true}).click()
  const confirm = panel.getByRole("button",{name:"Reference selected (1)"})
  await expect(confirm).toBeVisible()
  await panel.getByRole("button",{name:"Parent folder"}).focus()
  await page.keyboard.press("Enter")
  await expect(panel.getByText("docs",{exact:true})).toBeVisible()
  await expect(confirm).toBeVisible()
  await expect(search).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(panel.getByRole("button",{name:"Browse folders"})).toBeVisible()
  await expect(search).toBeFocused()
  await expect(confirm).toBeVisible()
  await confirm.click()
  await expect(editor).toContainText("Keep draft")
  await expect(editor.locator('[data-type="mention"]')).toHaveText("@docs/" + name)
  await expect(editor).toBeFocused()
  expect(sends).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("keyboard preview transfers focus and Escape returns to the original search", async ({page}) => {
  const {open, editor, panel, previews, sends, observation} = await setup(page)
  await editor.fill("Draft")
  await open()
  const search = panel.getByRole("searchbox")
  await search.fill("春季")
  await expect(panel.getByText(name,{exact:true})).toBeVisible()
  await panel.getByRole("button",{name:"Preview " + name,exact:true}).focus()
  await page.keyboard.press("Enter")
  await expect(panel).toContainText("评审稿 & 计划")
  await expect(panel.getByRole("button",{name:"Back",exact:true})).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(search).toHaveValue("春季")
  await expect(search).toBeFocused()
  await expect(panel.getByText(name,{exact:true})).toBeVisible()
  expect(previews).toEqual([path])
  await page.keyboard.press("Enter")
  await expect(editor).toContainText("Draft")
  await expect(editor.locator('[data-type="mention"]')).toHaveText("@docs/" + name)
  await open()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(editor).toBeFocused()
  expect(sends).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("pointer Back returns without focusing a text input or losing the pending selection", async ({page}, info) => {
  const {open, editor, panel, previews, sends, observation} = await setup(page)
  const touch = info.project.name === "phone-chromium" || info.project.name === "tablet-chromium"
  const activate = (control: Locator) => touch ? control.tap() : control.click()
  const browse = panel.getByRole("button", {name:"Browse folders"})
  const back = panel.getByRole("button", {name:"Back",exact:true})
  await editor.fill("Keep draft")
  await open()
  await activate(browse)
  await panel.evaluate(element => {
    element.addEventListener("focusin", event => {
      if (event.target instanceof HTMLInputElement) element.setAttribute("data-input-focused", "true")
    })
  })
  await activate(panel.getByText("docs", {exact:true}))
  await activate(panel.getByText(name, {exact:true}))
  const confirm = panel.getByRole("button", {name:"Reference selected (1)"})
  await expect(confirm).toBeVisible()
  await activate(panel.getByRole("button", {name:"Preview " + name,exact:true}))
  await expect(panel).toContainText("评审稿 & 计划")
  await activate(back)
  await expect(confirm).toBeVisible()
  await expect(back).toBeFocused()
  await activate(back)
  await expect(browse).toBeFocused()
  await expect(panel).not.toHaveAttribute("data-input-focused", "true")
  await expect(confirm).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(panel).toHaveCount(0)
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText("Keep draft")
  expect(previews).toEqual([path])
  expect(sends).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})

test("removing the last selected file keeps Escape inside the picker", async ({page}) => {
  const {open, editor, panel, sends, observation} = await setup(page)
  await editor.fill("Draft to keep")
  await open()
  await panel.getByRole("button", {name:"Browse folders"}).click()
  await panel.getByText("docs", {exact:true}).click()
  await panel.getByText(name, {exact:true}).click()
  await panel.getByRole("button", {name:"Selected (1)", exact:true}).press("Enter")
  await panel.getByRole("button", {pressed:true}).press("Enter")
  await expect(panel.getByRole("button", {name:"Selected (0)",exact:true})).toBeDisabled()
  await expect(panel.getByRole("searchbox")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(panel.getByRole("button", {name:"Browse folders"})).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(editor).toBeFocused()
  await expect(editor).toHaveText("Draft to keep")
  expect(sends).toEqual([])
  expect(observation.pageErrors).toEqual([])
  expect(observation.errorResponses).toEqual([])
})
