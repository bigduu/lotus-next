import { writeFile } from "node:fs/promises"
import { expect, test, type Locator } from "@playwright/test"

// Only the binary-backed chat pair owns a provider with these paced SSE scenarios.
test.skip(!process.env.LOTUS_REAL_CHAT_BINARY, "Requires the local deterministic provider")

async function heading(view: Locator) {
  return view.evaluate(element => {
    const top = element.getBoundingClientRect().top
    const first = [...element.querySelectorAll("h2")].find(node => node.getBoundingClientRect().top >= top)
    if (!first?.textContent || first.getBoundingClientRect().bottom > element.getBoundingClientRect().bottom) return null
    return { text: first.textContent, offset: Math.round(first.getBoundingClientRect().top - top) }
  })
}

const profile = process.env.LOTUS_PROFILE_READING === "1"
const scenarios = profile
  ? [{ width: 390, mode: "markdown" }, { width: 390, mode: "plain" }]
  : [{ width: 390, mode: "detach" }, { width: 1440, mode: "detach" }, { width: 390, mode: "follow" }]

for (const { width, mode } of scenarios) {
  test(`local JSONL stream at ${width}px — ${mode}`, async ({ browser, page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "en-US")
    })
    await page.goto(process.env.LOTUS_REAL_BAMBOO_BASE_URL!)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const editor = page.getByRole("textbox", { name: "Messages", exact: true })
    const view = page.locator("[data-chat-body] [data-history-viewport]")
    const gap = () => view.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
    const stop = button("Stop generation")
    const jump = button("Scroll to bottom")
    await expect(editor).toBeVisible()
    if (width < 600) await button("Menu").click()
    await button("New Session").click()
    await editor.fill(`${process.env.LOTUS_REAL_USER_MARKER}:reading-${profile ? mode : "short"}`)
    if (profile) {
      const cdp = await page.context().newCDPSession(page)
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 })
      await browser.startTracing(page, {
        path: info.outputPath("reading.trace.json"),
        categories: ["devtools.timeline", "blink.user_timing", "v8.execute", "disabled-by-default-v8.cpu_profiler"],
      })
      await page.evaluate(() => {
        for (const name of ["wheel", "keydown", "scroll"]) {
          document.addEventListener(name, event => {
            if (name === "scroll" && !(event.target as Element)?.matches?.("[data-history-viewport]")) return
            performance.measure(name + "-delay", { start: event.timeStamp, end: performance.now() })
          }, { capture: true, passive: true })
        }
        new PerformanceObserver(list => {
          for (const task of list.getEntries()) {
            performance.measure("longtask", { start: task.startTime, duration: task.duration })
          }
        }).observe({ type: "longtask" })
        const observer = new MutationObserver(() => {
          if (document.querySelector("[data-chat-body] [data-virtual-history] .assistant-streamdown")) {
            performance.mark("committed")
            observer.disconnect()
          }
        })
        observer.observe(document.body, { childList: true, subtree: true })
        performance.mark("sending")
      })
    }
    const ack = page.waitForResponse(res => res.url().endsWith("/api/v1/chat") && res.request().method() === "POST")
    await button("Send message").click()
    expect(await (await ack).json()).toMatchObject({ status: "local_started" })
    const live = view.locator(".assistant-streamdown-streaming")
    await expect(live).toContainText("Section 021")
    await expect(stop).toBeVisible()
    await expect.poll(gap).toBeLessThanOrEqual(2)
    let anchor: Awaited<ReturnType<typeof heading>> = null
    if (mode !== "follow") {
      await view.hover()
      await page.evaluate(() => { performance.mark("wheel") })
      await page.mouse.wheel(0, -700)
      await expect(jump).toBeVisible()
      await expect.poll(gap).toBeGreaterThan(500)
      await expect(stop).toBeVisible()
      if (mode !== "plain") {
        anchor = await heading(view)
        if (!anchor) throw new Error("Expected a full section heading in the reading viewport")
        if (profile) await live.getByRole("heading", { name: anchor.text, exact: true }).selectText()
      }
      if (profile) await page.keyboard.press("Shift")
      await expect(live).toContainText("Section 032")
      if (anchor) {
        expect(await heading(view)).toEqual(anchor)
        if (profile) expect(await page.evaluate(() => getSelection()?.toString())).toBe(anchor.text)
      }
    }
    const saved = view.locator("[data-virtual-history] .assistant-streamdown")
    await expect(stop).toBeHidden()
    await expect(saved).toContainText(profile ? "Section 110" : "Section 042")
    await expect(live).toHaveCount(0)
    if (mode !== "plain") {
      await expect(saved.getByRole("heading", { level: 2 })).toHaveCount(profile ? 110 : 42)
      await expect(saved.locator("pre")).toHaveCount(profile ? 18 : 7)
    }
    if (profile) {
      const result = await page.evaluate(() => {
        const at = (name: string) => performance.getEntriesByName(name)[0].startTime
        const tasks = performance.getEntriesByName("longtask")
        return { sending: at("sending"), wheel: at("wheel"), committed: at("committed"),
          tasks: tasks.map(({ startTime, duration }) => [startTime, duration]),
          input: performance.getEntriesByType("measure").filter(entry => entry.name.endsWith("-delay"))
            .map(({ name, startTime, duration }) => [name, startTime, duration]) }
      })
      await browser.stopTracing()
      await writeFile(info.outputPath("reading.json"), JSON.stringify(result))
    }
    if (mode !== "follow") {
      await expect(jump).toBeVisible()
      expect(await gap()).toBeGreaterThan(500)
      if (anchor) expect(await heading(view)).toEqual(anchor)
      await jump.click()
    }
    await expect(jump).toBeHidden()
    await expect.poll(gap).toBeLessThanOrEqual(2)
  })
}
