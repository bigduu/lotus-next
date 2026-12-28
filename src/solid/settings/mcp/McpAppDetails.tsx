import { createMemo, For, Show } from "solid-js"
import { Pencil, Plug, Trash2 } from "@lucide/solid"
import type { McpServer } from "@services/mcp"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { McpToolList } from "./McpToolList"
import type { AppTab } from "./mcpState"
import "./mcp-details.css"

const mask = "••••••"

function endpoint(url: string) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : mask
  } catch {
    return mask
  }
}

export function McpAppDetails(props: {
  server: McpServer
  tab: AppTab
  connected: boolean
  version: number
  locked: boolean
  refreshing: boolean
  onTab: (tab: AppTab) => void
  onRefresh: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const text = createUiText()
  const count = () => props.connected && props.server.runtime?.tool_count
  const settings = createMemo(() => {
    const transport = props.server.config.transport
    const unset = text("not_set_2f5f1d6f")
    const masked = (names: string[]) => names.map((key) => `${key} · ${mask}`).join("\n") || unset
    const rows = [
      [text("mcp_app_id"), props.server.id],
      [text("mcp_transport"), text(transport.type === "stdio" ? "mcp_stdio" : "mcp_remote")],
    ]
    if (transport.type === "stdio") {
      const command = transport.command
      rows.push(
        [text("command_928f87d4"), /^[\w./\\:-]+$/.test(command) ? command.split(/[\\/]/).pop() || mask : mask],
        [text("mcp_args"), transport.args.length ? mask : unset],
        [text("working_directory_3db7b06b"), transport.cwd || unset],
        [text("environment_variables_ae27b474"), masked(Object.keys(transport.env))],
      )
    } else {
      rows.push(
        [text("mcp_endpoint"), endpoint(transport.url)],
        [text("request_headers_70378530"), masked(transport.headers.map((header) => header.name))],
      )
    }
    return rows
  })

  return <>
    <div class="mcp-filters mcp-detail-tabs">
      <button type="button" aria-pressed={props.tab === "tools" ? "true" : "false"} onClick={() => props.onTab("tools")}>
        {text("mcp_tools")}<Show when={count()}><span>{count()}</span></Show>
      </button>
      <button type="button" aria-pressed={props.tab === "config" ? "true" : "false"} onClick={() => props.onTab("config")}>
        {text("mcp_config")}
      </button>
    </div>
    <Show when={props.tab === "tools"} fallback={<>
      <dl class="mcp-config">
        <For each={settings()}>{(row) => <div><dt>{row[0]}</dt><dd dir="auto">{row[1]}</dd></div>}</For>
      </dl>
      <div class="mcp-config-actions">
        <Button type="button" variant="outline" disabled={props.locked} onClick={() => props.onEdit()}>
          <Pencil aria-hidden="true" />{text("mcp_edit_config")}
        </Button>
        <Button type="button" variant="ghost" class="text-destructive" disabled={props.locked} onClick={() => props.onDelete()}>
          <Trash2 aria-hidden="true" />{text("mcp_remove_app")}
        </Button>
      </div>
    </>}>
      <Show when={props.connected} fallback={
        <div class="mcp-tool-message">
          <Plug aria-hidden="true" />
          <p>{text("mcp_tools_unavailable")}</p>
          <Button type="button" variant="link" onClick={() => props.onTab("config")}>{text("mcp_view_config")}</Button>
        </div>
      }>
        <McpToolList serverId={props.server.id} version={props.version}
          locked={props.locked} refreshing={props.refreshing} onRefresh={() => props.onRefresh()} />
      </Show>
    </Show>
  </>
}
