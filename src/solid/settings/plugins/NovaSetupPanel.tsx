import { Download, Play, RotateCw } from "@lucide/solid"
import type { NovaAppSetupReport } from "@services/plugin"
import { createMemo } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { DesktopReleases } from "./OfficialPluginCards"
import { Button } from "../../ui/button"

export type NovaSetupError = "loading" | "legacy" | "unknown" | null
const setupActionClass = "h-auto min-h-8 max-w-full whitespace-normal py-1.5"
const reasonKeys: Record<string, Parameters<ReturnType<typeof createUiText>>[0]> = {
  app_not_required: "plugin_nova_app_not_required",
  unsupported_host: "plugin_nova_app_unsupported",
  connector_missing: "plugin_nova_app_connector_required",
  incomplete_install: "plugin_nova_app_connector_unverified",
  unverified_install: "plugin_nova_app_connector_unverified",
  publisher_not_trusted: "plugin_nova_app_connector_unverified",
  source_not_trusted: "plugin_nova_app_connector_unverified",
  legacy_cli_unavailable: "plugin_nova_app_legacy_cli",
  artifact_unavailable: "plugin_nova_app_artifact_unavailable",
  connector_version_mismatch: "plugin_nova_app_version_mismatch",
}

const updateReasons: typeof reasonKeys = {
  app_not_older: "plugin_nova_app_update_not_older",
  app_not_managed: "plugin_nova_app_update_unmanaged",
  app_running: "plugin_nova_app_update_running",
  app_changed: "plugin_nova_app_update_changed",
  artifact_changed: "plugin_nova_app_update_changed",
  local_sign_failed: "plugin_nova_app_sign_failed",
  archive_checksum_mismatch: "plugin_nova_app_install_checksum",
  update_failed: "plugin_nova_app_update_failed",
  artifact_unavailable: "plugin_nova_app_artifact_unavailable",
  connector_version_mismatch: "plugin_nova_app_update_target",
  unsupported_host: "plugin_nova_app_unsupported",
}

export function novaUpdateReasonKey(reason?: string | null) {
  return reason && Object.hasOwn(updateReasons, reason) ? updateReasons[reason] : undefined
}

export function NovaSetupPanel(props: {
  report: NovaAppSetupReport | null
  error: NovaSetupError
  disabled: boolean
  installing: boolean
  launched?: NovaAppSetupReport["launch_result"]
  updating: boolean
  reconnecting: boolean
  reconnectSent: boolean
  starting: boolean
  startSent: boolean
  canReconnect: boolean
  onInstall: () => void
  onUpdate: () => void
  onStart: () => void
  onReconnect: () => void
}) {
  const uiText = createUiText()
  const readiness = createMemo(() => {
    const report = props.report
    const app = report?.app
    const installed = app?.success && app.state === "installed"
    const reason = report?.host.reason ?? report?.connector.reason ?? report?.capability.reason ?? report?.install.reason
    const missingWithMismatchedArtifact = app?.success && app.state === "missing" && reason === "connector_version_mismatch"
    const blockedUpdate = app?.version !== report?.connector.version || !app?.connector_compatible
      ? novaUpdateReasonKey(report?.update?.reason) : undefined
    const installedStatus = report?.update?.available
      ? report.launch_verification ? "nova_app_auto_update" : "plugin_nova_app_update_guidance"
      : blockedUpdate ?? (app?.connector_compatible ? "plugin_nova_app_installed" : "plugin_nova_app_version_mismatch")
    const status = props.error === "loading" ? "loading_4927a53b" : props.error === "legacy" ? "plugin_nova_app_legacy_backend" : props.error
      ? "plugin_nova_app_unknown" : installed ? installedStatus
        : missingWithMismatchedArtifact ? "plugin_nova_app_missing_connector_mismatch"
          : report?.install.available ? "plugin_nova_app_missing" : reasonKeys[reason ?? ""] ?? "plugin_nova_app_unknown"
    return { app, installed, status } as const
  })
  const mcpLabels: Record<string, Parameters<ReturnType<typeof createUiText>>[0]> = {
    ready: "plugin_connected", connecting: "connecting_a898478b", error: "error_0bc1fb72",
    degraded: "plugin_degraded", stopped: "stopped_f006455e", not_observed: "plugin_connection_unknown",
  }
  const mac = () => props.report?.host.os === "macos"
  const compatible = () => readiness().installed && readiness().app?.connector_compatible
  return <section class="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
    <h4 class="flex flex-wrap items-center gap-2 font-medium text-foreground">
      {uiText(mac() ? "plugin_nova_setup_title" : "plugin_nova_desktop")}
      {readiness().installed ? <span> v{readiness().app?.version}</span> : null}
    </h4>
    <p role="status" class={readiness().installed && !compatible() ? "font-medium text-foreground" : undefined}>{uiText(readiness().status)}</p>
    {props.launched ? <p role="status">{uiText(props.launched === "repaired" ? "desktop_launch_repaired" : "desktop_launch_opened")}</p> : null}
    {props.report?.launch_verification && (props.report.install.available || props.report.update?.available)
      ? <p>{uiText("desktop_launch_notice")}</p> : null}
    {mac() ? <DesktopReleases id="nova" version={props.report?.connector.version} /> : null}
    {props.startSent ? <p role="status">{uiText("plugin_nova_app_start_sent")}</p> : null}
    {props.reconnectSent ? <p role="status">{uiText("plugin_nova_app_reconnect_sent")}</p> : null}
    {!props.report ? <p>{uiText("plugin_nova_setup_macos")}</p> : null}
    {mac() && (props.report?.install.available || props.report?.update?.available) ? <p>{uiText("desktop_app_local_sign")}</p> : null}
    {mac() && !props.report?.update?.available && (props.report?.install.available || compatible()) ? <>
      <p>{uiText(props.report?.launch_verification ? "nova_app_auto_permissions" : "plugin_nova_setup_permissions")}</p>
      {compatible() && !props.canReconnect ? <p>{uiText("plugin_nova_app_reconnect_unavailable")}</p> : null}
    </> : null}
    {props.report ? <details class="space-y-1">
      <summary class="cursor-pointer">{uiText("plugin_nova_details")}</summary>
      <p>{uiText("plugin_host", { os: props.report.host.os, arch: props.report.host.arch })}</p>
      {props.report.connector.version ? <p>{uiText("plugin_nova_version", { version: props.report.connector.version })}</p> : null}
      {readiness().installed ? <p class="break-all">{uiText("plugin_nova_app_location", { path: readiness().app?.path ?? "" })}</p> : null}
      {props.report.observation ? <>
        <p>{uiText(props.launched ? "nova_app_launch_observed" : "plugin_nova_app_runtime_unverified")}</p>
        <p>{uiText("plugin_nova_app_mcp_observation", { state: uiText(mcpLabels[props.report.observation.mcp.state] ?? "plugin_connection_unknown") })}</p>
      </> : null}
    </details> : null}
    {props.report?.update?.available ? <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="font-medium text-foreground">v{readiness().app?.version} → v{props.report.artifact?.version}</span>
      <Button size="sm" class={setupActionClass} disabled={props.disabled || props.error !== null} onClick={props.onUpdate}>
        <Download class="size-4" />{uiText(props.updating ? "plugin_nova_app_updating" : "plugin_nova_app_update")}
      </Button>
    </div> : mac() && props.report?.connector.state === "verified" && (!readiness().installed || compatible()) ? (
      <div class="flex flex-wrap items-center justify-end gap-2">
        {readiness().installed && props.report?.start ? <Button size="sm" class={setupActionClass} variant="secondary"
          disabled={props.disabled || props.error !== null || !props.report.start.available} onClick={props.onStart}>
          <Play class="size-4" />{props.starting ? uiText("plugin_nova_app_starting") : uiText("plugin_nova_app_start")}
        </Button> : null}
        {readiness().installed ? <Button size="sm" class={setupActionClass} variant="secondary" disabled={props.disabled || !props.canReconnect} onClick={props.onReconnect}>
          <RotateCw class="size-4" />{props.reconnecting ? uiText("plugin_nova_app_reconnecting") : uiText("plugin_nova_app_reconnect")}
        </Button> : <Button size="sm" class={setupActionClass} disabled={props.disabled || props.error !== null || !props.report?.install.available} onClick={props.onInstall}>
          <Download class="size-4" />{props.installing ? uiText("installing_19658d9f") : uiText("plugin_nova_app_install")}
        </Button>}
      </div>
    ) : null}
  </section>
}
