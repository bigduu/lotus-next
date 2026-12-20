import type { JianduDesktopReport, NovaAppSetupReport } from "@services/plugin"

type DesktopReport = JianduDesktopReport | NovaAppSetupReport
export type DesktopAction = "install" | "update"
export interface DesktopIntent {
  type: "desktop"
  id: "nova" | "jiandu"
  reviewed: DesktopReport
  result?: DesktopReport["launch_result"]
  launchedPath?: string
}

function sameArtifact(reviewed: DesktopReport, report: DesktopReport) {
  return reviewed.artifact && report.artifact &&
    reviewed.artifact.artifact_id === report.artifact.artifact_id &&
    reviewed.artifact.version === report.artifact.version &&
    reviewed.artifact.sha256 === report.artifact.sha256
}

/** A host upgrade must not silently add an automatic launch to an earlier choice. */
export function sameDesktopSelection(reviewed: DesktopReport, report: DesktopReport) {
  return sameArtifact(reviewed, report) && report.app?.path === reviewed.app?.path &&
    report.app?.version === reviewed.app?.version &&
    Boolean(report.launch_verification) === Boolean(reviewed.launch_verification) &&
    Boolean("local_signing" in report && report.local_signing) === Boolean("local_signing" in reviewed && reviewed.local_signing)
}

/** Apply the same target checks to the POST launch receipt and the independent GET. */
export function matchesDesktop(intent: DesktopIntent, report?: DesktopReport | null) {
  const { reviewed, id } = intent
  if (!report || !sameArtifact(reviewed, report) || !report.app || report.app.state !== "installed" ||
    report.app.version !== reviewed.artifact?.version || report.app.signing !== "ad_hoc" ||
    !report.app.development || (reviewed.app?.path && report.app.path !== reviewed.app.path) ||
    (intent.launchedPath && intent.launchedPath !== report.app.path)) return false
  return "plugin_id" in report ? id === "nova" && report.app.success && report.app.connector_compatible === true &&
    report.connector.version === report.app.version : id === "jiandu"
}

export function launchFailure(action: DesktopAction, reason: string | null) {
  switch (reason) {
    case "launch_failed": return action === "install" ? "desktop_launch_failed" : "desktop_launch_update_failed"
    case "launch_rolled_back": return "desktop_launch_rolled_back"
    case "launch_unconfirmed": return "desktop_launch_unconfirmed"
    default: return null
  }
}
