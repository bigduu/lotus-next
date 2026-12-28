import { createUniqueId, Show } from "solid-js"
import { ChevronRight, Globe, RotateCw, Terminal } from "@lucide/solid"
import { ServerStatus, type McpServer } from "@services/mcp"
import { isMcpServerPathId } from "@services/mcp/types"
import { createUiText } from "../../shell/uiText"
import { Switch } from "../../ui/switch"
import { McpAppIcon } from "./McpAppIcon"
import { McpAppDetails } from "./McpAppDetails"
import { canReconnect, connection, runtimeHint, statusLabels, type AppAction, type AppTab } from "./mcpState"

export function McpAppRow(props: {
  server: McpServer
  confirmed: boolean
  locked: boolean
  rejection?: string
  pending?: AppAction
  tab?: AppTab
  version: number
  onTab: (tab?: AppTab) => void
  onAction: (action: AppAction) => void
  onEdit: () => void
  onDelete: () => void
}) {
  const text = createUiText()
  const nameId = createUniqueId()
  const detailId = createUniqueId()
  const name = () => props.server.name || props.server.id
  const local = () => props.server.config.transport.type === "stdio"
  const state = () => connection(props.server, props.confirmed, props.pending)
  const available = () => props.server.enabled && (state() === ServerStatus.Ready || state() === ServerStatus.Degraded)
  const hint = () => props.confirmed && !props.pending && !props.rejection && runtimeHint(props.server)
  const locked = () => props.locked || !isMcpServerPathId(props.server.id)
  const count = () => text("count_tools", { count: props.server.runtime?.tool_count ?? 0 })
  const retry = () => canReconnect(props.server) && !props.pending
  const show = (tab: AppTab) => {
    props.onTab(tab)
    requestAnimationFrame(() => {
      const detail = document.getElementById(detailId)
      if (detail && detail.getBoundingClientRect().bottom > window.innerHeight) {
        detail.parentElement?.scrollIntoView({ block: "nearest" })
      }
    })
  }
  return <li class="mcp-row" data-server-id={props.server.id}>
    <div class="mcp-columns">
      <button type="button" class="mcp-name" aria-expanded={props.tab ? "true" : "false"} aria-controls={props.tab ? detailId : undefined}
        aria-labelledby={nameId} title={name()} onClick={() => props.tab ? props.onTab() : show(available() || retry() ? "tools" : "config")}>
        <ChevronRight class="mcp-arrow" aria-hidden="true" />
        <McpAppIcon server={props.server} />
        <span id={nameId} dir="auto">{name()}</span>
      </button>
      <span class="mcp-transport">
        <Show when={local()} fallback={<Globe aria-hidden="true" />}><Terminal aria-hidden="true" /></Show>
        {text(local() ? "mcp_stdio" : "mcp_remote")}
      </span>
      <div class="mcp-observation">
        <span class="mcp-state" data-state={state()}>
          {text(statusLabels[state()])}<Show when={state() === ServerStatus.Degraded}> {count()}</Show>
        </span>
        <Show when={hint()}>{(key) => <span class="mcp-hint">{text(key())}</span>}</Show>
      </div>
      <div class="mcp-row-action">
        <Show when={retry()} fallback={
          <button type="button" aria-describedby={nameId} onClick={() => show(available() ? "tools" : "config")}>
            {available() ? count() : text("mcp_view_config")}
          </button>
        }>
          <button type="button" disabled={locked()} aria-describedby={nameId} onClick={() => props.onAction("reconnect")}>
            <RotateCw aria-hidden="true" class="size-3.5 shrink-0" />{text("mcp_reconnect")}
          </button>
        </Show>
      </div>
      <div class="mcp-switch">
        <Switch checked={props.server.enabled} disabled={locked()} aria-describedby={nameId}
          aria-label={text(props.server.enabled ? "disable_4e6fd0e2" : "enable_action")}
          onCheckedChange={(value) => props.onAction(value ? "enable" : "disable")} />
      </div>
    </div>
    <Show when={props.rejection}>{(message) =>
      <p class="mcp-rejection" role="alert">{message()}</p>}
    </Show>
    <Show when={props.tab}>{(tab) => <div class="mcp-inline" id={detailId}>
      <McpAppDetails server={props.server} tab={tab()} connected={available()} version={props.version}
        locked={locked()} refreshing={props.pending === "refresh"} onTab={props.onTab}
        onRefresh={() => props.onAction("refresh")} onEdit={props.onEdit} onDelete={props.onDelete} />
    </div>}</Show>
  </li>
}
