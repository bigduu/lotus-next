import { Database, ExternalLink, Link2, Monitor, PackageCheck } from "@lucide/solid"
import { useContext } from "solid-js"
import { SettingsTasks } from "../SettingsTasks"
import { createUiText } from "../../shell/uiText"
import { isOfficialSource, pluginName } from "@/lib/settings/officialPlugins"
import type { InstalledPluginView, PluginSourceNpm } from "@services/plugin"
import { Badge } from "../../ui/badge"
import { Button } from "../../ui/button"
import type { JSX } from "@solidjs/web"

type AppId = "nova" | "jiandu"
const appNames = { nova: "Nova", jiandu: "Jiandu" } as const

// A Bamboo receipt says nothing about what is installed on the browser's computer.
export function DesktopReleases(props: { id: AppId; version?: string | null }) {
  const uiText = createUiText()
  const name = appNames[props.id]
  const tag = () => props.version && /^\d+\.\d+\.\d+$/.test(props.version) ? "/tag/v" + props.version : ""
  return <a class="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
    href={`https://github.com/bigduu/${name}/releases${tag()}`} target="_blank" rel="noreferrer">
    {uiText("app_releases", { name })}<ExternalLink class="size-3 shrink-0" />
  </a>
}

function AppCard(props: {
  id: AppId
  integration?: InstalledPluginView
  onManage: (id: AppId) => void
  desktop?: JSX.Element
  children: JSX.Element
}) {
  const uiText = createUiText()
  const tasks = useContext(SettingsTasks)
  const custom = () => props.integration && !isOfficialSource(props.integration)
  const title = () => props.integration ? pluginName(props.integration) : appNames[props.id]
  return <article aria-label={title()} class="flex min-w-0 flex-col py-3" tabindex={-1}
    ref={(node) => { if (props.id === "jiandu") tasks?.arrive("jianduSetup", node) }}>
    <div class="flex items-start gap-3">
      <div class="order-last flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        {props.id === "nova" ? <Monitor class="size-5" /> : <Database class="size-5" />}
      </div>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <h3 class="settings-subheading break-all">{title()}</h3>
          <Badge variant="outline">{uiText(custom() ? "plugin_custom_source" : "plugin_official")}</Badge>
        </div>
        <p class="mt-1 text-xs text-muted-foreground">{custom() ? props.id : uiText(props.id === "nova" ? "plugin_nova_subtitle" : "plugin_jiandu_subtitle")}</p>
      </div>
    </div>
    {custom() ? null : <div class="my-3 space-y-2">
      <p class="text-sm leading-relaxed text-muted-foreground">{uiText(props.id === "nova" ? "plugin_nova_description" : "plugin_jiandu_description")}</p>
      <DesktopReleases id={props.id} />
      {props.desktop}
    </div>}
    {props.integration ? <div class="mt-auto flex flex-wrap items-center justify-between gap-3 pt-3">
      <span class="text-xs text-muted-foreground">{uiText(props.integration.status === "installing"
        ? "installing_possibly_an_incomplete_installation_ce4290b2" : "plugin_integrated")} · v{props.integration.version}</span>
      <Button size="sm" variant="secondary" class="h-auto min-h-8 max-w-full whitespace-normal break-all" onClick={() => props.onManage(props.id)}>
        <PackageCheck class="size-4" />{uiText("plugin_manage_installed", { name: title() })}
      </Button>
    </div> : <div class="flex flex-1 flex-col gap-3 pt-3">
      <h4 class="text-xs font-medium">{uiText("app_integration")}</h4>
      {props.children}
    </div>}
  </article>
}

export function OfficialPluginCards(props: {
  nova?: InstalledPluginView
  novaSource?: PluginSourceNpm | null
  installing: boolean
  disabled: boolean
  onInstallNova: () => void
  jiandu?: InstalledPluginView
  onManage: (id: AppId) => void
  novaSetup: JSX.Element
  novaVerified: boolean
  jianduSetup: JSX.Element
  jianduDesktop: JSX.Element
}) {
  const uiText = createUiText()
  return (
    <div class="settings-apps grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-x-6">
      <AppCard id="nova" integration={props.nova} onManage={props.onManage}>
        {props.novaVerified ? props.novaSetup : <>
          {props.novaSetup ?? <p class="text-xs leading-relaxed text-muted-foreground">{uiText("plugin_nova_setup_macos")}</p>}
          <div class="mt-auto flex flex-wrap items-center justify-between gap-3 pt-3">
            {props.novaSource ? <a class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              href={`https://www.npmjs.com/package/${props.novaSource.package}/v/${props.novaSource.version}`} target="_blank" rel="noreferrer">npm · v{props.novaSource.version}<ExternalLink class="size-3" /></a> : <span class="text-xs text-muted-foreground">{uiText(props.novaSource === null ? "plugin_release_unknown" : "loading_4927a53b")}</span>}
            <Button size="sm" onClick={props.onInstallNova} disabled={props.disabled || !props.novaSource}>
              <Link2 class="size-4" />{props.installing ? uiText("installing_19658d9f") : uiText("plugin_install_nova")}
            </Button>
          </div>
        </>}
      </AppCard>
      <AppCard id="jiandu" desktop={props.jianduDesktop} integration={props.jiandu} onManage={props.onManage}>{props.jianduSetup}</AppCard>
    </div>
  )
}
