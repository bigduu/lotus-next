import { expect, test } from "@playwright/test"
import { expectComposerText } from "./support/composer"

test.skip(!process.env.LOTUS_REAL_CHAT_BINARY, "Requires the local deterministic provider")

for (const width of [390, 1440]) for (const scenario of ["stop", "reject"]) {
  test(`local JSONL recovery at ${width}px after ${scenario}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "en-US")
    })
    const requests: string[] = []
    page.on("request", request => {
      const path = new URL(request.url()).pathname
      if (request.method() !== "GET" && /\/(chat|stop|retry|execute|truncate)(\/|$)/.test(path)) requests.push(path)
    })
    const base = process.env.LOTUS_REAL_BAMBOO_BASE_URL!
    const marker = process.env.LOTUS_REAL_USER_MARKER!
    await page.goto(base)
    const button = (name: string) => page.getByRole("button", { name, exact: true })
    const editor = page.getByRole("textbox", { name: "Messages", exact: true })
    const send = button("Send message")
    const body = page.locator("[data-chat-body]")
    await expect(editor).toBeVisible()
    if (width < 600) await button("Menu").click()
    await button("New Session").click()
    const original = scenario === "stop" ? marker + ":reading-short" : marker + ":reject-local\n\nSecond paragraph"
    await editor.fill(original)
    const receipt = page.waitForResponse(r => r.url().endsWith("/api/v1/chat") && r.request().method() === "POST")
    await send.click()
    const ack = await (await receipt).json()
    expect(ack.status).toBe("local_started")
    const history = async () => (await (await page.request.get(base + "/api/v1/history/" + ack.session_id)).json()).messages
    const first = expect.objectContaining({ id: ack.message_id, role: "user", content: original })
    const stop = button("Stop generation")
    if (scenario === "stop") {
      await expect(body.locator(".assistant-streamdown-streaming")).toContainText("Section 001")
      const exactStop = `/api/v1/sessions/${ack.session_id}/runs/stop`
      const response = page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === exactStop)
      await stop.click()
      const receipt = await response
      expect(receipt.request().headers()["bamboo-run-id"]).toBe(ack.message_id)
      const stopped = page.getByText("Generation stopped. Partial replies are not saved to history.", { exact: true })
      await expect(stopped).toBeVisible()
      await expect(stop).toBeHidden()
      await page.reload()
      await expect(stopped).toBeVisible()
      await expect(body.locator("[data-message-row]")).toHaveText([original])
      await expect(body.locator(".assistant-streamdown")).toHaveCount(0)
      expect(await history()).toEqual([first])
      // Older paired hosts negotiate the original header route after a missing exact endpoint.
      const fallback = [404, 405].includes(receipt.status()) ? [`/api/v1/stop/${ack.session_id}`] : []
      expect(requests).toEqual(["/api/v1/chat", exactStop, ...fallback])
      return
    }

    const edit = button("Edit and resend")
    const alert = body.getByRole("alert")
    const checkFailure = async () => {
      await expect(alert).toContainText("HTTP 400")
      await expect(alert).toContainText("as a new message")
      await expect(button("View diagnostics")).toBeVisible()
      await expect(button("Retry generation")).toHaveCount(0)
      await expect(edit).toBeEnabled()
      await expect(edit).toBeInViewport()
      await expectComposerText(editor, "")
    }
    await checkFailure()
    await edit.click()
    await expectComposerText(editor, original)
    await editor.press("ControlOrMeta+a")
    await editor.press("Backspace")
    await expectComposerText(editor, "")
    await page.reload()
    await checkFailure()
    await editor.fill("My unsent draft")
    await expect(edit).toBeDisabled()
    await expectComposerText(editor, "My unsent draft")
    await editor.press("ControlOrMeta+a")
    await editor.press("Backspace")
    await edit.click()
    await expectComposerText(editor, original)
    await expect(editor).toBeFocused()
    expect(await history()).toEqual([first])
    expect(requests).toEqual(["/api/v1/chat"])
    // The provider accepts the corrected input. The rejected turn stays in history.
    const corrected = original.replace(":reject-local", ":corrected")
    await editor.press("ControlOrMeta+a")
    await page.keyboard.insertText(corrected)
    await expectComposerText(editor, corrected)
    await send.click()
    await expect(body.locator("[data-virtual-history] .assistant-streamdown")).toContainText(process.env.LOTUS_REAL_ASSISTANT_MARKER!)
    await expect(alert).toHaveCount(0)
    expect(await history()).toEqual([first, expect.objectContaining({ role: "user", content: corrected }),
      expect.objectContaining({ role: "assistant", content: process.env.LOTUS_REAL_ASSISTANT_MARKER })])
    expect(requests).toEqual(["/api/v1/chat", "/api/v1/chat"])
  })
}
