import { cleanup, effect, signal, Text, View, Scroll } from "nsh"
import { Button, DialogFrame, IconButton, typography } from "../lotus-kit"
import type { AppLocale } from "../../src/shared/i18n/localeOptions"
import type { BrowserState } from "../../src/services/browser/types"
import { browserTarget, type BrowserBridge, type BrowserCommand, type ToolResult } from "./BrowserBridge"
import { samePage } from "./BrowserTools"
import { text } from "./preferences"
import { desktopText as t } from "./locales/desktopText"

type Options = {
  session: string
  page: BrowserState
  bridge: BrowserBridge
  locale: AppLocale
  onOpenChange?: (open: boolean) => void
  read: (signal: AbortSignal) => Promise<BrowserState>
}
function status(result: ToolResult | null) {
  if (!result) return ""
  if (result.ok) return "count" in result ? t("imported").replace("{{count}}", String(result.count)) : ""
  switch (result.code) {
    case "cancelled":
      return ""
    case "busy":
      return text("browser_request_busy")
    case "stale":
    case "forbidden":
      return t("stale")
    case "unavailable":
      return t("toolUnavailable")
    default:
      return text("browser_management_failed")
  }
}

// Never repurpose an open management dialog for a replacement tab or engine.
export function BrowserManagement(props: Options) {
  type List = Extract<ToolResult, { extensions: unknown }>
  const selected = signal<BrowserState | null>(null),
    pending = signal(false)
  const listing = signal<List | null>(null),
    report = signal<ToolResult | null>(null)
  let request: AbortController | undefined
  let activeBridge: BrowserBridge | undefined
  const current = (page: BrowserState, latest: BrowserState) =>
    !!latest &&
    activeBridge === props.bridge &&
    samePage(page, latest) &&
    page.url === latest.url &&
    !!browserTarget(props.session, latest)
  const close = () => {
    request?.abort()
    request = undefined
    pending.set(false)
    selected.set(null)
    props.onOpenChange?.(false)
    listing.set(null)
    report.set(null)
  }
  cleanup(close)
  effect(() => {
    const page = selected()
    if (page && !current(page, props.page)) close()
  })
  async function run(command: BrowserCommand) {
    const page = selected()
    if (!page || request || !current(page, props.page)) return
    const controller = new AbortController()
    request = controller
    pending.set(true)
    report.set(null)
    const live = () => !controller.signal.aborted && request === controller && current(page, props.page)
    try {
      const latest = await props.read(controller.signal)
      if (!live()) return
      if (!current(page, latest)) {
        report.set({ ok: false, code: "stale" })
        return
      }
      const result = await props.bridge(props.session, latest, command, props.locale, controller.signal)
      if (!live()) return
      if (result.ok && "extensions" in result) listing.set(result)
      report.set(result)
    } catch {
      if (live()) report.set({ ok: false, code: "unavailable" })
    } finally {
      if (request === controller) {
        request = undefined
        pending.set(false)
      }
    }
  }
  function open() {
    if (!browserTarget(props.session, props.page) || selected()) return
    activeBridge = props.bridge
    props.onOpenChange?.(true)
    selected.set(props.page)
    void run({ action: "list" })
  }
  return (
    <View>
      <IconButton id="browser-tools" icon="blocks" label={text("browser_menu")} onPress={open} />
      <If when={!!selected()}>
        <DialogFrame title={text("browser_menu")} onDismiss={close}>
          <View class="shrink gap-4 rounded-2xl border border-border bg-card p-5">
            <View class="flex-row items-center gap-2">
              <View class="min-w-0 flex-1 gap-1">
                <Text class="text-base font-semibold text-foreground">{text("browser_menu")}</Text>
                <Text class="truncate text-xs text-muted-foreground">
                  {new URL(selected()?.url ?? "about:blank").origin}
                </Text>
              </View>
              <IconButton
                id="browser-tools-refresh"
                icon="refresh"
                label={text("refresh_aee88743")}
                disabled={pending()}
                onPress={() => void run({ action: "list" })}
              />
              <IconButton id="browser-tools-close" icon="close" label={text("close_3fd47edc")} onPress={close} />
            </View>
            <Scroll class="shrink">
              <View class="gap-3">
                <Text class={typography.muted}>{text("browser_import_cookies_help")}</Text>
                <Button
                  id="browser-import-cookies"
                  label={text("browser_import_cookies")}
                  disabled={pending()}
                  onPress={() => void run({ action: "import" })}
                />
                <View class="gap-2 border-t border-border pt-3">
                  <Text class="text-sm font-medium text-foreground">{text("browser_extensions")}</Text>
                  <Text class={typography.muted}>{t("extensionHint")}</Text>
                  <Button
                    id="browser-extension-install"
                    label={text("browser_add_extension")}
                    disabled={pending()}
                    onPress={() => void run({ action: "install" })}
                  />
                </View>
                <If when={listing()?.extensions.length === 0}>
                  <Text class={typography.muted}>{t("noExtensions")}</Text>
                </If>
                <Each of={listing()?.extensions ?? []} key={(row) => row.id}>
                  {(row) => (
                    <View class="flex-row items-center gap-2 rounded-lg bg-muted px-3 py-1">
                      <Text class="min-w-0 flex-1 truncate text-sm text-foreground">{row().name}</Text>
                      <Text class={typography.muted}>{row().version}</Text>
                      <IconButton
                        id={"browser-extension-remove-" + row().id}
                        label={text("browser_remove_extension").replace("{{name}}", () => row().name)}
                        icon="trash"
                        disabled={pending()}
                        onPress={() => void run({ action: "remove", extension_id: row().id })}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
            <If when={listing()?.restart}>
              <Text class={typography.body}>{t("restartHint")}</Text>
            </If>
            <If when={pending() || !!status(report())}>
              <Text class={typography.muted}>{pending() ? t("pendingTool") : status(report())}</Text>
            </If>
          </View>
        </DialogFrame>
      </If>
    </View>
  )
}
