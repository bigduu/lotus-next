import { Download } from "@lucide/solid"
import type { JianduDesktopReport } from "@services/plugin"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import type { DesktopAction } from "./desktopChange"

const reasons: Record<string, Parameters<ReturnType<typeof createUiText>>[0]> = {
  app_not_managed: "jiandu_app_unmanaged",
  app_running: "jiandu_app_running",
  app_changed: "jiandu_app_changed",
  artifact_changed: "jiandu_app_changed",
  app_not_older: "jiandu_app_current",
  source_not_trusted: "jiandu_app_untrusted",
  publisher_not_trusted: "jiandu_app_untrusted",
  local_sign_failed: "jiandu_app_sign_failed",
  archive_checksum_mismatch: "jiandu_app_checksum",
  artifact_unavailable: "jiandu_app_unavailable",
  unsupported_host: "jiandu_app_unsupported",
  install_failed: "jiandu_app_failed",
  update_failed: "jiandu_app_failed",
}

export function jianduDesktopReason(reason?: string | null) {
  return reason && Object.hasOwn(reasons, reason) ? reasons[reason] : undefined
}

export function JianduDesktopPanel(props: {
  desktop: JianduDesktopReport
  disabled: boolean
  pending: boolean
  launched?: JianduDesktopReport["launch_result"]
  onChange: (action: DesktopAction) => void
}) {
  const uiText = createUiText()
  const action = () => props.desktop.install.available ? "install" : props.desktop.update.available ? "update" : null
  const installed = () => props.desktop.app?.state === "installed"
  const status = () => {
    if (props.launched) return props.launched === "repaired" ? "desktop_launch_repaired" : "desktop_launch_opened"
    if (props.desktop.launch_verification && action()) {
      return action() === "install" ? "jiandu_app_auto_install" : "jiandu_app_auto_update"
    }
    if (action() === "install") return "jiandu_app_install_hint"
    if (action() === "update") return "jiandu_app_update_hint"
    const reason = installed() ? props.desktop.update.reason : props.desktop.install.reason
    if (props.desktop.launch_verification && reason === "app_not_older") return "jiandu_app_installed"
    return jianduDesktopReason(reason) ?? (installed() ? "jiandu_app_installed" : "jiandu_app_unavailable")
  }
  return <section class="space-y-2 rounded-lg border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
    <h4 class="flex flex-wrap items-center gap-2 font-medium text-foreground">
      {uiText("jiandu_app_title")}
      {installed() && props.desktop.app?.version ? <span> v{props.desktop.app.version}</span> : null}
    </h4>
    <p role="status">{uiText(status())}</p>
    {action() && props.desktop.launch_verification ? <p>{uiText("desktop_launch_notice")}</p> : null}
    {action() ? <p>{uiText(props.desktop.local_signing ? "desktop_app_local_sign" : "jiandu_app_presigned")}</p> : null}
    {props.desktop.app ? <p class="break-all">{props.desktop.app.path}</p> : null}
    {action() && props.desktop.artifact ? <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="font-medium text-foreground">
        {action() === "update" ? `v${props.desktop.app?.version} → ` : ""}v{props.desktop.artifact.version}
      </span>
      <Button size="sm" class="h-auto min-h-8 max-w-full whitespace-normal py-1.5"
        disabled={props.disabled} onClick={() => {
          const selected = action()
          if (selected) props.onChange(selected)
        }}>
        <Download class="size-4" />{uiText(action() === "update"
          ? props.pending ? "jiandu_app_updating" : "jiandu_app_update"
          : props.pending ? "jiandu_app_installing" : "jiandu_app_install")}
      </Button>
    </div> : null}
  </section>
}
