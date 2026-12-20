import { Database, Download, ExternalLink, Monitor, PackageCheck } from "@lucide/solid"
import { createUiText } from "../../shell/uiText"
import { isOfficialSource, pluginName } from "@/lib/settings/officialPlugins"
import type { InstalledPluginView } from "@services/plugin"
import { Badge } from "../../ui/badge"
import { Button } from "../../ui/button"
import type { JSX } from "@solidjs/web"

export function OfficialPluginCards(props: {
  nova?: InstalledPluginView
  novaVersion?: string | null
  installing: boolean
  disabled: boolean
  onInstallNova: () => void
  jiandu?: InstalledPluginView
  onManage: (id: "nova" | "jiandu") => void
  novaSetup: JSX.Element
  novaVerified: boolean
  jianduSetup: JSX.Element
}) {
  const uiText = createUiText()
  const custom = (plugin?: InstalledPluginView) => plugin && !isOfficialSource(plugin)
  const title = (fallback: string, plugin?: InstalledPluginView) => plugin ? pluginName(plugin) : fallback
  const manage = (id: "nova" | "jiandu", plugin: InstalledPluginView) => (
    <div class="mt-auto flex flex-wrap items-center justify-between gap-3 pt-3">
      <span class="text-xs text-muted-foreground">{uiText(plugin.status === "installing"
        ? "installing_possibly_an_incomplete_installation_ce4290b2" : "installed_a8b6c39d")} · v{plugin.version}</span>
      <Button size="sm" variant="secondary" class="h-auto min-h-8 max-w-full whitespace-normal break-all" onClick={() => props.onManage(id)}>
        <PackageCheck class="size-4" />{uiText("plugin_manage_installed", { name: pluginName(plugin) })}
      </Button>
    </div>
  )
  return (
    <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-3">
      <article aria-label={title("Nova", props.nova)} class="flex min-w-0 flex-col rounded-xl border bg-card p-4">
        <div class="flex items-start gap-3">
          <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Monitor class="size-5" /></div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2"><h3 class="break-all text-sm font-semibold">{title("Nova", props.nova)}</h3><Badge variant="outline">{uiText(custom(props.nova) ? "plugin_custom_source" : "plugin_official")}</Badge></div>
            <p class="mt-1 text-xs text-muted-foreground">{custom(props.nova) ? "nova" : uiText("plugin_nova_subtitle")}</p>
          </div>
        </div>
        {custom(props.nova) ? null : <p class="my-4 text-sm leading-relaxed text-muted-foreground">{uiText("plugin_nova_description")}</p>}
        {props.nova ? manage("nova", props.nova) : props.novaVerified ? props.novaSetup : <>
          <div class="mb-3 flex flex-wrap gap-1.5"><Badge variant="secondary">macOS</Badge><Badge variant="secondary">Windows</Badge>{props.novaVersion ? <Badge variant="outline">npm · v{props.novaVersion}</Badge> : null}</div>
          {props.novaSetup ?? <p class="text-xs leading-relaxed text-muted-foreground">{uiText("plugin_nova_setup_macos")}</p>}
          <div class="mt-auto flex flex-wrap items-center justify-between gap-3 pt-3">
            {props.novaVersion ? <a class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              href={`https://www.npmjs.com/package/@bigduu/nova-plugin/v/${props.novaVersion}`} target="_blank" rel="noreferrer">{uiText("plugin_release_details")}<ExternalLink class="size-3" /></a> : <span class="text-xs text-muted-foreground">{uiText(props.novaVersion === null ? "plugin_release_unknown" : "loading_4927a53b")}</span>}
            <Button size="sm" onClick={props.onInstallNova} disabled={props.disabled || !props.novaVersion}>
              <Download class="size-4" />{props.installing ? uiText("installing_19658d9f") : uiText("plugin_install_nova")}
            </Button>
          </div>
        </>}
      </article>

      <article aria-label={title("Jiandu", props.jiandu)} class="flex min-w-0 flex-col rounded-xl border bg-card p-4">
        <div class="flex items-start gap-3">
          <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Database class="size-5" /></div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2"><h3 class="break-all text-sm font-semibold">{title("Jiandu", props.jiandu)}</h3><Badge variant="outline">{uiText(custom(props.jiandu) ? "plugin_custom_source" : "plugin_official")}</Badge></div>
            <p class="mt-1 text-xs text-muted-foreground">{custom(props.jiandu) ? "jiandu" : uiText("plugin_jiandu_subtitle")}</p>
          </div>
        </div>
        {custom(props.jiandu) ? null : <p class="my-4 text-sm leading-relaxed text-muted-foreground">{uiText("plugin_jiandu_description")}</p>}
        {props.jiandu ? manage("jiandu", props.jiandu) : <div class="flex flex-1 flex-col">{props.jianduSetup}</div>}
      </article>
    </div>
  )
}
