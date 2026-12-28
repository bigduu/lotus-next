import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js"
import { ChevronDown, ChevronLeft, ChevronRight, CodeXml, RefreshCw, Search } from "@lucide/solid"
import { mcpService, type McpToolInfo } from "@services/mcp"
import { createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"

const pageSize = 3

function ToolSummary(props: { tool: McpToolInfo }) {
  return <>
    <span class="mcp-code-icon"><CodeXml aria-hidden="true" /></span>
    <span class="min-w-0 flex-1">
      <code>{props.tool.original_name}</code>
      <Show when={props.tool.description}><span class="mcp-tool-description">{props.tool.description}</span></Show>
    </span>
  </>
}

export function McpToolList(props: {
  serverId: string
  version: number
  locked: boolean
  refreshing: boolean
  onRefresh: () => void
}) {
  const text = createUiText()
  const serverId = createMemo(() => props.serverId)
  const version = createMemo(() => props.version)
  const [tools, setTools] = createSignal<McpToolInfo[] | "error" | null>(null)
  const [query, setQuery] = createSignal("")
  const [start, setStart] = createSignal(0)
  const matches = createMemo(() => {
    const all = tools()
    if (!Array.isArray(all)) return []
    const needle = query().trim().toLowerCase()
    return needle ? all.filter((tool) =>
      tool.original_name.toLowerCase().includes(needle) || tool.description.toLowerCase().includes(needle)) : all
  })
  const search = (value: string) => {
    setQuery(value)
    setStart(0)
  }
  createEffect(
    () => [serverId(), version()] as const,
    ([id]) => {
      let active = true
      setTools(null)
      setStart(0)
      void mcpService.getTools(id).then((result) => {
        if (active) setTools(result)
      }).catch(() => { if (active) setTools("error") })
      return () => { active = false }
    },
  )
  return <>
    <div class="mcp-tool-bar">
      <label class="mcp-search">
        <Search aria-hidden="true" />
        <input type="search" aria-label={text("mcp_search_tools")} placeholder={text("mcp_search_tools")}
          value={query()} onInput={(event) => search(event.currentTarget.value)} />
      </label>
      <Button type="button" variant="outline" disabled={props.locked || props.refreshing}
        aria-busy={props.refreshing ? "true" : "false"} onClick={() => props.onRefresh()}>
        <RefreshCw aria-hidden="true" class={props.refreshing ? "motion-safe:animate-spin" : ""} />
        {text("refresh_tools_6fd87b32")}
      </Button>
    </div>
    <Switch>
      <Match when={tools() === null}><p class="mcp-tool-message" role="status">{text("loading_tools_3ab9b8bc")}</p></Match>
      <Match when={tools() === "error"}><p class="mcp-tool-message text-destructive" role="alert">{text("could_not_load_tools_7cf37d72")}</p></Match>
      <Match when={!tools()?.length}><p class="mcp-tool-message">{text("this_server_exposes_no_tools_ca0d2452")}</p></Match>
      <Match when={!matches().length}>
        <div class="mcp-tool-message">
          <p role="status">{text("mcp_no_matching_tools")}</p>
          <Button type="button" variant="link" onClick={() => search("")}>{text("clear_search_b6f00afa")}</Button>
        </div>
      </Match>
      <Match when={true}>
        <ul class="mcp-tools">
          <For each={matches().slice(start(), start() + pageSize)} keyed={(tool: McpToolInfo) => tool.alias}>
            {(tool) => <li>
              <Show when={tool().parameters != null} fallback={<div><ToolSummary tool={tool()} /></div>}>
                <details>
                  <summary><ToolSummary tool={tool()} /><ChevronDown aria-hidden="true" /></summary>
                  <div class="mcp-schema">
                    {text("argument_schema_50a739a9")}
                    <pre>{JSON.stringify(tool().parameters, null, 2)}</pre>
                  </div>
                </details>
              </Show>
            </li>}
          </For>
        </ul>
        <Show when={matches().length > pageSize}>
          <div class="mcp-tool-pages">
            <span aria-live="polite">{text("mcp_tool_range", {
              start: start() + 1, end: Math.min(start() + pageSize, matches().length), total: matches().length,
            })}</span>
            <Button type="button" size="icon" variant="outline" aria-label={text("subagent_previous_page")}
              disabled={!start()} onClick={() => setStart(start() - pageSize)}><ChevronLeft aria-hidden="true" /></Button>
            <Button type="button" size="icon" variant="outline" aria-label={text("subagent_next_page")}
              disabled={start() + pageSize >= matches().length} onClick={() => setStart(start() + pageSize)}><ChevronRight aria-hidden="true" /></Button>
          </div>
        </Show>
      </Match>
    </Switch>
  </>
}
