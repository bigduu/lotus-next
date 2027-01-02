import { expect, test } from "@playwright/test"
import { artifactFileForSource, artifactFilesForModule, installArtifactRuntime, standaloneScenario } from "./support/artifactRuntime.js"

const scenarios = [
  { name: "startup", content: "" },
  { name: "plain Markdown", content: "Renderer payload **plain Markdown**." },
  { name: "TypeScript fence", content: 'Renderer payload TypeScript.\n\n```ts\nconst greeting: string = "你好";\n```' },
  { name: "Mermaid diagram", content: 'Renderer payload Mermaid.\n\n```mermaid\nflowchart LR\n  A["Start"] --> B["Finish"]\n```' },
] as const

for (const scenario of scenarios) {
  test(`cold renderer payload for ${scenario.name}`, async ({ page, baseURL }, info) => {
    test.skip(info.project.name === "tablet-chromium", "uses the same assets as the desktop and phone")
    if (!baseURL) throw new Error("Run this test against the built artifact preview")

    const origin = new URL(baseURL).origin
    await page.emulateMedia({ reducedMotion: "reduce" })
    await page.addInitScript(() => {
      localStorage.setItem("bodhi_onboarded_v1", "1")
      localStorage.setItem("lotus_ui_locale_v1", "en-US")
      localStorage.setItem("lotus_next_last_session", "all-surface-session")
      performance.setResourceTimingBufferSize(500)
    })
    const messages = scenario.content
      ? [{ role: "assistant" as const, content: scenario.content, timestamp: "2026-09-03T00:00:00.000Z" }]
      : []
    const observation = await installArtifactRuntime(page, {
      ...standaloneScenario, origin, entryUrl: `${origin}/`,
    }, messages, { serveStaticFromLocalServer: true })
    const [parser, highlighter, mermaid, ...optionalFiles] = await Promise.all([
      artifactFileForSource("src/solid/markdown/AssistantMarkdown.tsx"),
      artifactFileForSource("src/solid/markdown/highlight/highlightCode.ts"),
      artifactFileForSource("src/solid/markdown/renderMermaid.ts"),
      artifactFilesForModule("src/solid/workbench/browser/createBrowserSession.ts"),
      artifactFilesForModule("src/services/browser/BrowserService.ts"),
      artifactFilesForModule("src/solid/workbench/ReviewPane.tsx"),
      artifactFilesForModule("src/solid/shell/ProjectManagerModal.tsx"),
      artifactFilesForModule("src/solid/shell/WorkspacePicker.tsx"),
      artifactFilesForModule("src/solid/shell/SessionContentSearch.tsx"),
      artifactFilesForModule("src/services/chat/sessionContentSearch.ts"),
      artifactFilesForModule("src/solid/ui/searchable-picker.tsx"),
      artifactFilesForModule("src/solid/ui/command.tsx"),
      artifactFilesForModule("src/solid/chat/ImagePrivacy.tsx"),
      artifactFilesForModule("src/solid/chat/QuickTaskEntry.tsx"),
      artifactFilesForModule("src/solid/shell/ImagePreviewDialog.tsx"),
      artifactFilesForModule("src/solid/chat/status/BackgroundCommandDetails.tsx"),
      artifactFilesForModule("src/lib/taskTemplates.ts"),
      artifactFilesForModule("src/solid/workbench/work/SupervisorOverview.tsx"),
    ])

    await page.goto(origin, { waitUntil: "domcontentloaded" })
    await expect(page.getByRole("textbox", { name: "Messages", exact: true })).toBeVisible()
    if (scenario.content) {
      const markdown = page.locator(".assistant-streamdown", { hasText: "Renderer payload" })
      await expect(markdown).toBeVisible()
      if (scenario.name === "TypeScript fence") {
        await expect(markdown.locator('[data-streamdown="code-block-body"] span[style]').first()).toBeVisible()
      }
      if (scenario.name === "Mermaid diagram") {
        const image = markdown.locator('[data-mermaid-state="ready"] img')
        await expect(image).toBeVisible()
        await expect.poll(() => image.evaluate((node) => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
      }
    }
    const readinessMs = await page.evaluate(() => performance.now())
    await page.waitForLoadState("networkidle")
    const scripts = await page.evaluate(() =>
      (performance.getEntriesByType("resource") as PerformanceResourceTiming[]).flatMap((resource) => {
        const url = new URL(resource.name)
        if (url.origin !== location.origin || !url.pathname.startsWith("/assets/") || !url.pathname.endsWith(".js")) return []
        return [{
          file: url.pathname.slice(1),
          decodedBytes: resource.decodedBodySize,
          encodedBytes: resource.encodedBodySize,
          transferBytes: resource.transferSize,
          responseEndMs: resource.responseEnd,
        }]
      }),
    )
    await info.attach("renderer-payload", {
      body: JSON.stringify({ scenario: scenario.name, readinessMs, scripts }),
      contentType: "application/json",
    })

    const files = scripts.map(({ file }) => file)
    expect(files.length).toBeGreaterThan(0)
    for (const file of optionalFiles.flat()) expect(files).not.toContain(file)
    expect(files.includes(parser)).toBe(scenario.name !== "startup")
    expect(files.includes(highlighter)).toBe(scenario.name === "TypeScript fence")
    expect(files.includes(mermaid)).toBe(scenario.name === "Mermaid diagram")
    expect(observation.pageErrors).toEqual([])
    expect(observation.failedRequests).toEqual([])
    expect(observation.errorResponses).toEqual([])
  })
}
