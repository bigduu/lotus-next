import { expect, test, type Page } from "@playwright/test"
import { installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const local = "http://127.0.0.1:54321"
const instances = [
  { profile: "embedded", name: "Bamboo", web: null },
  { profile: "a", name: "Atlas", web: "https://atlas.example", device_id: "station-a" },
  { profile: "b", name: "Boreal", web: "https://boreal.example", device_id: "station-b" },
]
const local_projects = [{id:"alpha", name:"Alpha"}, {id:"beta", name:"Beta"}]

async function setup(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("bodhi_onboarded_v1", "1")
    localStorage.setItem("lotus_next_last_session", "all-surface-session")
  })
  await installArtifactRuntime(page, standaloneScenario, [], { bootstrapRequestState: "local_bypass" })
}

async function enter(page: Page, phone: boolean) {
  await page.goto(standaloneScenario.entryUrl)
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
  if (phone) await page.getByRole("button", { name: "菜单", exact: true }).click()
}

test("embedded board needs no login, verifies frame sender and leaves remote sign-in on the team site", async ({page, context},info) => {
  await setup(page)
  const legacy: string[] = []
  page.on("request", request => {
    const path = new URL(request.url()).pathname
    if (/\/api\/v1\/(tickets\/|projects\/[^/]+\/(manager|scan|goals)|personal\/project-reports)/.test(path)) legacy.push(path)
  })
  await page.route("**/api/v1/dubhive/clients", route => route.fulfill({json:{instances,local_projects,clients:[]}}))
  await page.route("**/api/v1/dubhive/workspace", route => {
    expect(route.request().postDataJSON()).toEqual({op:"open",embedded:true})
    return route.fulfill({json:{url:local,code:crypto.randomUUID()}})
  })
  await context.route(local+"/**", route => route.fulfill({contentType:"text/html",body:"<p>Board</p>"}))
  await context.route("https://atlas.example/**", route => route.fulfill({contentType:"text/html",body:"<title>Atlas</title>"}))
  await enter(page,info.project.name==="phone-chromium")
  await page.getByTestId("dubhive-workspace-open").click()
  const frame = page.getByTestId("dubhive-frame")
  await expect(frame).toHaveAttribute("src", /lotus-launch\.html\?parent=/)
  await expect(page.getByTestId("dubhive-login")).toHaveCount(0)
  await page.evaluate(origin => window.dispatchEvent(new MessageEvent("message", {
    origin,source:window,data:{type:"dubhive:workspace",status:"ready"},
  })),local)
  await expect(frame).toBeHidden()
  await frame.contentFrame().locator("body").evaluate(() => {
    window.parent.postMessage({type:"dubhive:workspace",status:"ready"},new URLSearchParams(location.search).get("parent")!)
  })
  await expect(frame).toBeVisible()
  await page.getByTestId("dubhive-switch").selectOption("a")
  const link=page.getByTestId("dubhive-board")
  await expect(link).toHaveAttribute("href","https://atlas.example")
  await expect(frame).toHaveCount(0)
  const [tab]=await Promise.all([context.waitForEvent("page"),link.click()])
  await expect(tab).toHaveTitle("Atlas")
  expect(await tab.evaluate(()=>[window.opener,document.referrer])).toEqual([null,""])
  await tab.close()
  await page.getByTestId("dubhive-back").click()
  await expect(page.getByRole("banner")).toContainText("All-surface acceptance")
  expect(legacy).toEqual([])
})

test("same-name targets are selected by instance and Bamboo project, stale grants require a reload",async({page},info)=>{
  await setup(page)
  const clients = ["a","b"].map((id,i)=>({
    device_id:"station-"+id, name:"Station", profile:id,target_id:"shared",target_name:"Roadmap",
    projects:[{...local_projects[i],key:i?"key-b":null as string|null}],
  }))
  let stale=true
  await page.route("**/api/v1/dubhive/clients",async route=>{
    if(route.request().method()==="GET")return route.fulfill({json:{clients,local_projects,instances}})
    const data=route.request().postDataJSON()
    expect(data).toEqual({device_id:"station-a",profile:"a",target_id:"shared",expected:clients[0].projects[0].key??"",project_id:"alpha"})
    if(stale){
      stale=false
      return route.fulfill({status:409,json:{error:"conflict"}})
    }
    clients[0].projects[0].key=data.expected?null:"key-a"
    await route.fulfill({json:{key:clients[0].projects[0].key??""}})
  })
  await enter(page, info.project.name==="phone-chromium")
  await page.getByTestId("dubhive-settings").click()
  const project=page.getByTestId("dubhive-project"),client=page.getByTestId("dubhive-client")
  const instance=page.getByTestId("dubhive-instance"),save=page.getByTestId("dubhive-save")
  await project.selectOption("beta")
  await expect(instance).toHaveValue("b")
  await expect(instance).toBeDisabled()
  await expect(save).toHaveText("撤销授权")
  const choose=async()=>{
    await project.selectOption("alpha")
    await instance.selectOption("a")
    await client.selectOption("shared")
    await save.click()
  }
  await choose()
  await expect(page.getByRole("alert").filter({hasText:"未能确认"})).toBeVisible()
  await page.getByRole("button",{name:"重试",exact:true}).click()
  await choose()
  await expect(save).toHaveText("撤销授权")
  await expect(instance).toHaveValue("a")
  await expect(client).toHaveValue("shared")
  await save.click()
  await expect(save).toHaveText("授权项目")
  await project.selectOption("beta")
  await expect(instance).toHaveValue("b")
})
