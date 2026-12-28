import { Show } from "solid-js"
import { Plug, Terminal } from "@lucide/solid"
import type { McpServer } from "@services/mcp"
import github from "@/assets/mcp/github.svg"
import figma from "@/assets/mcp/figma.svg"
import notion from "@/assets/mcp/notion.svg"
import linear from "@/assets/mcp/linear.svg"
import filesystem from "@/assets/mcp/filesystem.svg"
import slack from "@/assets/mcp/slack.svg"

const icons = new Map(Object.entries({ github, figma, notion, linear, filesystem, slack }))

export function McpAppIcon(props: { server: McpServer }) {
  const key = () => props.server.id.toLowerCase()
  return <span class="mcp-icon" aria-hidden="true">
    <Show when={icons.get(key())} fallback={
      <span class="mcp-generic">
        <Show when={props.server.config.transport.type === "stdio"} fallback={<Plug />}><Terminal /></Show>
      </span>
    }>
      {(src) => <img src={src()} alt="" class={key() === "github" ? "mcp-monochrome" : ""} />}
    </Show>
  </span>
}
