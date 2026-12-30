import { createMemo, For, Show } from "solid-js"
import { createUiText } from "../../shell/uiText"
import { ServerStatus, type McpServer } from "@services/mcp"
import { connection, statusLabels } from "../mcp/mcpState"
import { Badge } from "../../ui/badge"
import { Switch } from "../../ui/switch"

export function PluginRuntime(props: {
  desktop: boolean
  ids: string[]
  servers: McpServer[]
  confirmed: boolean
  disabled: boolean
  onToggle: (server: McpServer, enabled: boolean) => void
}) {
  const uiText = createUiText()
  return (
    <Show when={props.ids.length}><div class="mt-3 space-y-2 py-2">
      <p class="text-xs font-medium">{uiText("plugin_connections")}</p>
      {!props.confirmed ? <p class="text-xs text-muted-foreground">{uiText("plugin_connections_unknown")}</p> : null}
      <For each={props.ids}>{(id) => {
        const server = createMemo(() => props.confirmed ? props.servers.find((item) => item.id === id) : undefined)
        const status = createMemo(() => {
          const current = server()
          if (!current) return undefined
          return current.enabled ? connection(current, props.confirmed) : "off"
        })
        const label = () => {
          const state = status()
          if (!state) return uiText("plugin_connection_unknown")
          if (state === "off") return uiText("disabled_bc5a87a7")
          if (state === ServerStatus.Degraded) return uiText("plugin_degraded")
          return uiText(statusLabels[state])
        }
        return (
          <div class="flex flex-wrap items-center gap-3 text-xs">
            <span class="min-w-0 flex-1 break-all text-muted-foreground">{server()?.name || id}</span>
            <Badge variant={status() === ServerStatus.Error ? "destructive" : "outline"}>{label()}</Badge>
            <Show when={server()}>{(current) => <Switch checked={current().enabled} disabled={props.disabled}
              aria-label={uiText("plugin_toggle_connection", { name: current().name || id })}
              onCheckedChange={(enabled) => props.onToggle(current(), enabled)} />}</Show>
          </div>
        )
      }}</For>
      <p class="text-xs leading-relaxed text-muted-foreground">{uiText(props.desktop ? "plugin_connection_scope" : "plugin_mcp_scope")}</p>
    </div></Show>
  )
}
