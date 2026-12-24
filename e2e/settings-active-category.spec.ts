import {expect,test} from "@playwright/test";
import {installArtifactRuntime,standaloneScenario} from "./support/artifactRuntime.js";
for(const viewport of [{width:820,height:500},{width:1440,height:420},{width:390,height:620},{width:320,height:480}]){
 test("search-selected category remains discoverable "+viewport.width,async({page},info)=>{
  test.skip(info.project.name!=="desktop-chromium", "Explicit viewport checks run in one Chromium project");
  await page.setViewportSize(viewport);
  await page.addInitScript(()=>{localStorage.setItem("bodhi_onboarded_v1","1");localStorage.setItem("lotus_ui_locale_v1","zh-CN");localStorage.setItem("lotus_experience_mode_v1","advanced");});
  const obs=await installArtifactRuntime(page,standaloneScenario);
  await page.route("**/api/v1/bamboo/keyword-masking",route=>route.fulfill({json:{entries:[]}}));
  await page.goto(standaloneScenario.entryUrl+"#settings/general");
  const settings=page.locator('[data-slot="settings-page"]');
  await expect(settings.getByRole("heading",{name:"通用",exact:true})).toBeVisible();
  const search=settings.getByRole("textbox",{name:"搜索设置"});
  await search.fill("发送前脱敏");
  await expect(settings.locator("nav").getByRole("button",{name:"发送前脱敏",exact:true})).toBeVisible();
  await search.press("Enter");
  await expect(settings.getByRole("heading",{name:"发送前脱敏",exact:true})).toBeVisible();
  await expect(search).toHaveValue("");
  await expect(settings.getByRole("heading",{name:"发送前脱敏",exact:true})).toBeFocused();
  const metrics=await settings.evaluate(el=>{
    const n=el.querySelector("nav.settings-nav")!, current=n.querySelector('[aria-current="page"]')!, nr=n.getBoundingClientRect(),cr=current.getBoundingClientRect();
    return {navTop:nr.top,navBottom:nr.bottom,currentTop:cr.top,currentBottom:cr.bottom,navScrollTop:n.scrollTop,navHeight:n.clientHeight,navScrollHeight:n.scrollHeight,current:current.textContent?.trim(),picker:(el.querySelector("#settings-category") as HTMLSelectElement)?.value,bodyScroll:document.documentElement.scrollWidth,bodyWidth:document.documentElement.clientWidth};
  });
  expect(metrics.bodyScroll).toBeLessThanOrEqual(metrics.bodyWidth+1);
  if(viewport.width>=768) expect(metrics.currentBottom).toBeLessThanOrEqual(metrics.navBottom+1);
  else expect(metrics.picker).toBe("masking");
  expect(obs.pageErrors).toEqual([]); expect(obs.errorResponses).toEqual([]);
 })
}

test("a deep-linked category is exposed without pinning manual navigation scroll", async ({page}, info)=>{
  test.skip(info.project.name!=="desktop-chromium", "Explicit viewport checks run in one Chromium project");
  await page.setViewportSize({width:820,height:500});
  await page.addInitScript(()=>{localStorage.setItem("bodhi_onboarded_v1","1");localStorage.setItem("lotus_ui_locale_v1","zh-CN");localStorage.setItem("lotus_experience_mode_v1","advanced");});
  const obs=await installArtifactRuntime(page,standaloneScenario);
  await page.route("**/api/v1/bamboo/keyword-masking",route=>route.fulfill({json:{entries:[]}}));
  await page.goto(standaloneScenario.entryUrl+"#settings/masking");
  const settings=page.locator('[data-slot="settings-page"]');
  await expect(settings.getByRole("heading",{name:"发送前脱敏",exact:true})).toBeVisible();
  const nav=settings.locator("nav.settings-nav");
  await expect(nav.getByRole("button",{name:"发送前脱敏",exact:true})).toBeInViewport({ratio:1});
  await nav.evaluate(el=>el.scrollTop=0);
  await settings.getByRole("textbox",{name:"搜索设置"}).focus();
  await expect.poll(()=>nav.evaluate(el=>el.scrollTop)).toBe(0);
  await nav.getByRole("button",{name:"通用",exact:true}).click();
  await expect(settings.getByRole("heading",{name:"通用",exact:true})).toBeVisible();
  expect(obs.pageErrors).toEqual([]);
  expect(obs.errorResponses).toEqual([]);
})
