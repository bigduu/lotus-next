import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { expect, test } from "@playwright/test"
import { surfaceMotion } from "../src/shared/theme/motion.js"

// Exercise the production CSS cascade, including media-query specificity.
// jsdom does not implement :active or prefers-reduced-motion.
const assetDirectory = path.resolve("dist/assets")
const styles = readdirSync(assetDirectory)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(path.join(assetDirectory, name), "utf8"))
  .join("\n")

test("button press feedback respects reduced motion and disabled slotted controls", async ({ page }) => {
  await page.setContent(`<style>${styles}</style>
    <button class="button-interaction" style="margin:40px;width:120px;height:40px">Save</button>
    <a class="button-interaction" aria-disabled="true" style="display:inline-block;padding:20px">Unavailable</a>`)
  const button = page.getByRole("button", { name: "Save" })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await button.hover()
  await page.mouse.down()
  await expect(button).toHaveCSS("transform", "matrix(0.98, 0, 0, 0.98, 0, 0)")
  await page.mouse.up()

  await page.emulateMedia({ reducedMotion: "reduce" })
  await button.hover()
  await page.mouse.down()
  await expect(button).toHaveCSS("transform", "none")
  await page.mouse.up()

  await page.emulateMedia({ reducedMotion: "no-preference" })
  const disabled = page.locator('[aria-disabled="true"]')
  await disabled.hover()
  await page.mouse.down()
  await expect(disabled).toHaveCSS("transform", "none")
  await page.mouse.up()
})

test("surface enter and exit share timing tokens and reduced motion removes animation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.setContent(`<style>${styles}</style><div data-testid="surface" data-state="open"
    class="${surfaceMotion}">Menu</div>`)
  const surface = page.getByTestId("surface")
  await expect(surface).toHaveCSS("animation-duration", "0.22s")
  await expect(surface).toHaveCSS("animation-timing-function", "cubic-bezier(0.2, 0.8, 0.2, 1)")
  await surface.evaluate((el) => el.setAttribute("data-state", "closed"))
  await expect(surface).toHaveCSS("animation-duration", "0.14s")
  for (const state of ["delayed-open", "instant-open"]) {
    await surface.evaluate((el, value) => el.setAttribute("data-state", value), state)
    await expect(surface).toHaveCSS("animation-duration", "0.22s")
  }
  await surface.evaluate((el) => el.setAttribute("data-state", "closed"))
  await page.emulateMedia({ reducedMotion: "reduce" })
  await expect(surface).toHaveCSS("animation-name", "none")
  await surface.evaluate((el) => el.setAttribute("data-state", "open"))
  await expect(surface).toHaveCSS("animation-name", "none")
})

test("send and thinking feedback stay still in reduced motion and VDI mode", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.setContent(`<style>${styles}</style>
    <div data-composer-surface data-submitting></div><span class="thinking-orbit"></span>`)
  const names = () => page.evaluate(() => [
    getComputedStyle(document.querySelector("[data-composer-surface]")!, "::after").animationName,
    getComputedStyle(document.querySelector(".thinking-orbit")!).animationName,
  ])
  expect(await names()).toEqual(["send-trace", "thinking-orbit"])
  await page.emulateMedia({ reducedMotion: "reduce" })
  expect(await names()).toEqual(["none", "none"])
  await page.evaluate(() => { document.body.dataset.vdiSafe = "true" })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  expect(await names()).toEqual(["none", "none"])
})

test("workspace and usage feedback use theme timing without animating layout", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" })
  await page.setContent(`<style>${styles}</style>
    <div class="workbench-tools"></div>
    <div class="home-welcome"><svg class="home-mark"><path /></svg></div>
    <div class="usage-fill" style="--usage-fill:.25"></div>
    <svg><circle class="context-ring" /></svg>`)
  const bar = page.locator(".usage-fill")
  await expect(bar).toHaveCSS("transition-property", "transform")
  await expect(bar).toHaveCSS("transition-duration", "0.22s")
  await expect(bar).toHaveCSS("transform", "matrix(0.25, 0, 0, 1, 0, 0)")
  await expect(page.locator(".context-ring")).toHaveCSS("transition-property", "stroke-dashoffset, color")
  await expect(page.locator(".workbench-tools")).toHaveCSS("transition-property", "translate, opacity")
  const durations = () => page.locator(".usage-fill, .context-ring, .workbench-tools, .home-mark path")
    .evaluateAll(nodes => nodes.map(node => getComputedStyle(node).transitionDuration))
  await page.emulateMedia({ reducedMotion: "reduce" })
  expect(await durations()).toEqual(["0s", "0s", "0s", "0s"])
  await page.evaluate(() => { document.body.dataset.vdiSafe = "true" })
  await page.emulateMedia({ reducedMotion: "no-preference" })
  expect(await durations()).toEqual(["0s", "0s", "0s", "0s"])
})
