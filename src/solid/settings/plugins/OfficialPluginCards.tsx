import { Database, Download, ExternalLink, Monitor, PackageCheck } from "@lucide/solid"
import { createUiText } from "../../shell/uiText"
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
  onManageNova: () => void
  novaSetup: JSX.Element
  jianduSetup: JSX.Element
}) {
  const uiText = createUiText()
  return (
    <div class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-3">
      <article aria-label="Nova" class="flex min-w-0 flex-col rounded-xl border bg-card p-4">
        <div class="flex items-start gap-3">
          <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Monitor class="size-5" /></div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2"><h3 class="text-sm font-semibold">Nova</h3><Badge variant="outline">{uiText("plugin_official")}</Badge></div>
            <p class="mt-1 text-xs text-muted-foreground">{uiText("plugin_nova_subtitle")}</p>
          </div>
        </div>
        <p class="my-4 text-sm leading-relaxed text-muted-foreground">{uiText("plugin_nova_description")}</p>
        <div class="mb-3 flex flex-wrap gap-1.5"><Badge variant="secondary">macOS</Badge><Badge variant="secondary">Windows</Badge>{props.novaVersion ? <Badge variant="outline">npm · v{props.novaVersion}</Badge> : null}</div>
        {props.novaSetup}
        <div class="mt-auto flex flex-wrap items-center justify-between gap-3 pt-3">
          {props.novaVersion ? <a class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            href={`https://www.npmjs.com/package/@bigduu/nova-plugin/v/${props.novaVersion}`} target="_blank" rel="noreferrer">{uiText("plugin_release_details")}<ExternalLink class="size-3" /></a> : <span class="text-xs text-muted-foreground">{uiText(props.novaVersion === null ? "plugin_release_unknown" : "loading_4927a53b")}</span>}
          <Button size="sm" onClick={props.nova ? props.onManageNova : props.onInstallNova} disabled={props.disabled || (!props.nova && !props.novaVersion) || props.nova?.status === "installing"}>
            {props.nova ? <PackageCheck class="size-4" /> : <Download class="size-4" />}
            {props.installing || props.nova?.status === "installing" ? uiText("installing_19658d9f") : props.nova ? uiText("plugin_manage_installed") : uiText("plugin_install_nova")}
          </Button>
        </div>
      </article>

      <article aria-label="Jiandu" class="flex min-w-0 flex-col rounded-xl border bg-card p-4">
        <div class="flex items-start gap-3">
          <div class="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary"><Database class="size-5" /></div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2"><h3 class="text-sm font-semibold">Jiandu</h3><Badge variant="outline">{uiText("plugin_official")}</Badge></div>
            <p class="mt-1 text-xs text-muted-foreground">{uiText("plugin_jiandu_subtitle")}</p>
          </div>
        </div>
        <p class="my-4 text-sm leading-relaxed text-muted-foreground">{uiText("plugin_jiandu_description")}</p>
        <div class="flex flex-1 flex-col">{props.jianduSetup}</div>
      </article>
    </div>
  )
}
