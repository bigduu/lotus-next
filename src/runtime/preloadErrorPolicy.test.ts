import { describe, expect, it } from "vitest"

import { importWithLocalPreloadRecovery, isClaimedLocalPreloadError, isLocalFeaturePreloadError, mayBeLocalWebKitPreloadError } from "./preloadErrorPolicy"

describe("local feature preload error policy", () => {
  it.each([
    new Error("Failed to fetch dynamically imported module: /assets/renderMermaid-AbC.js"),
    "Failed to fetch /assets/recoverMermaidRenderer-AbC.js",
    "Failed to fetch dynamically imported module: https://app.example/assets/Settings-AbC_123.js",
    "Failed to fetch dynamically imported module: https://app.example/assets/SettingsPage-AbC_123.js",
    "Unable to preload CSS for /base/assets/Settings-z9-Y.js?revision=next",
    "Unable to preload CSS for /base/assets/Settings-z9-Y.css?revision=next",
    new Error("Unable to preload CSS for /assets/Settings-z9-Y.css"),
    new Error("Failed to fetch dynamically imported module: /assets/Settings-z9-Y.js"),
    new Error("Importing a module script failed: /assets/Settings-123.js#retry"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/WorkflowRunsContent-AbC_123.js"),
    "Unable to preload CSS for /base/assets/WorkflowRunsContent-z9-Y.css?revision=next",
    "Failed to fetch dynamically imported module: https://app.example/assets/runDiagnostic-AbC_123.js",
    new Error("Unable to preload CSS for /base/assets/runDiagnostic-z9-Y.css?revision=next"),
    new Error("Importing a module script failed: /assets/RunDiagnosticsDialogContent-123.js#retry"),
    "Unable to preload CSS for /assets/RunDiagnosticsDialogContent-z9-Y.css",
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/HostFolderBrowser-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/NewChatWorktreeControl-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/QuickTaskEntry-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: /app/assets/SessionContentSearch-AbC_123.js?message-search-retry=1"),
    new Error("Failed to fetch dynamically imported module: /app/assets/ScheduleRuns-AbC_123.js?schedule-history-retry=1"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/BrowserPane-AbC_123.js"),
    "Unable to preload CSS for /base/assets/BrowserPane-z9-Y.css?revision=next",
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/TicketWorkPanel-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/ChatTicketWork-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/ConversationClearDialogContent-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/ProjectWorkBoard-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/ProjectManagerModal-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/ImagePrivacy-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/ImagePreviewDialog-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/WorkspacePicker-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/searchable-picker-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/BackgroundCommandDetails-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/SupervisorOverview-AbC_123.js"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/PersonalBot-AbC_123.js"),
    new Error("Unable to preload CSS for https://app.example/assets/PersonalBot-AbC_123.css"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/FollowupCenter-AbC_123.js"),
    new Error("Unable to preload CSS for https://app.example/assets/FollowupCenter-AbC_123.css"),
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/followups-AbC_123.js"),
    new Error("Unable to preload CSS for https://app.example/assets/followups-AbC_123.css"),
    "Unable to preload CSS for /base/assets/ProjectWorkBoard-z9-Y.css",
    new Error("Failed to fetch dynamically imported module: https://app.example/assets/SupervisorManagedSessions-AbC_123.js"),
  ])("routes only known shell-preserving feature failures locally", (payload) => {
    expect(isLocalFeaturePreloadError(payload)).toBe(true)
  })

  it.each([
    "Failed to fetch /assets/settings-AbC.js",
    "Failed to fetch /assets/Settings.js",
    "Failed to fetch /assets/SettingsPanel-AbC.css",
    "Failed to fetch /assets/WorkflowRunsContent.js",
    "Failed to fetch /assets/WorkflowRunsDialog-AbC.js",
    "Failed to fetch /assets/workflowrunscontent-AbC.js",
    "Failed to fetch /assets/vendor-mermaid-AbC.js",
    "Failed to fetch /assets/runDiagnostic.js",
    "Failed to fetch /assets/RunDiagnosticsDialogContent.js",
    "Failed to fetch /assets/runDiagnostics-AbC.js",
    "Failed to fetch /assets/RunDiagnosticsDialog-AbC.js",
    "Failed to fetch /assets/HostFolderBrowser.js",
    "Failed to fetch /assets/NewChatWorktreeControl.js",
    "Failed to fetch /assets/QuickTaskEntry.js",
    "Failed to fetch /assets/BrowserPane.js",
    "Failed to fetch /assets/ImagePrivacyOther-AbC.js",
    "Failed to fetch /assets/ImagePreviewDialog.js",
    "Failed to fetch /assets/ImagePreviewDialogOther-AbC.js",
    "Failed to fetch /assets/WorkspacePickerOther-AbC.js",
    "Failed to fetch /assets/searchable-picker-extra.js.map",
    "Failed to fetch /assets/BackgroundCommandDetailsOther-AbC.js",
    "Failed to fetch /assets/SupervisorOverviewOther-AbC.js",
    "Failed to fetch /assets/PersonalBotOther-AbC.js",
    "Failed to fetch /assets/FollowupCenterOther-AbC.js",
    "Failed to fetch /assets/followupsOther-AbC.js",
    "Failed to fetch /assets/LazyBrowserPaneView-AbC.js",
    "Failed to fetch /assets/LazyTicketWorkPanel-AbC.js",
    "Failed to fetch /assets/LazyChatTicketWork-AbC.js",
    "Failed to fetch /assets/LazySupervisorManagedSessionsPanel-AbC.js",
    "Failed to fetch /assets/ConversationClearDialog-AbC.js",
    "Failed to fetch /assets/ConversationClearDialogContent.js",
    "Failed to fetch /assets/ProjectWorkDialog-AbC.js",
    new Error("Failed to fetch /assets/renderPdf-AbC.js"),
    { message: "Failed to fetch /assets/Settings-AbC.js" },
    null,
  ])("keeps unrelated or ambiguous preload failures on the existing policy", (payload) => {
    expect(isLocalFeaturePreloadError(payload)).toBe(false)
  })

  it("claims only the WebKit error rejected by the locally recovering import", async () => {
    const failure = new TypeError("Importing a module script failed.")
    const unrelated = new TypeError(failure.message)
    expect(mayBeLocalWebKitPreloadError(failure)).toBe(false)

    const attempt = importWithLocalPreloadRecovery(() => Promise.reject(failure))
    expect(mayBeLocalWebKitPreloadError(failure)).toBe(true)
    expect(mayBeLocalWebKitPreloadError(unrelated)).toBe(true)
    await expect(attempt).rejects.toBe(failure)
    expect(isClaimedLocalPreloadError(failure)).toBe(true)
    expect(isClaimedLocalPreloadError(unrelated)).toBe(false)
    expect(mayBeLocalWebKitPreloadError(failure)).toBe(false)
  })
})
