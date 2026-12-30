import { createEffect, createSignal } from "solid-js"
import { apiClient } from "@services/api"
import type { BambooConfig } from "@services/common/ServiceFactory"
import { createUiText } from "../shell/uiText"

export function SubagentEffortHelp(props: { id: string }) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  const [limit, setLimit] = createSignal<number>()
  createEffect(open, (expanded) => {
    setLimit(undefined)
    if (!expanded) return
    let current = true
    void apiClient.get<BambooConfig>("/bamboo/config", { cache: "no-store" }).then((config) => {
      const depth = config?.subagents?.max_spawn_depth
      if (current && typeof depth === "number" && Number.isInteger(depth) && depth >= 0 && depth <= 0xffff_ffff) {
        setLimit(depth)
      }
    }).catch(() => { /* Retain the labeled example when the Host cannot confirm its limit. */ })
    return () => { current = false }
  })

  return <details class="settings-disclosure" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{text("subagent_effort_help")}</summary>
    <div class="space-y-2 pb-2 text-xs leading-5 text-muted-foreground">
      <p id={props.id}>{text("subagent_effort_modes")}</p>
      <p>{text("subagent_effort_rules")}</p>
      <p>{text("subagent_effort_depth")} {limit() === undefined
        ? text("subagent_effort_example")
        : text("subagent_effort_limit", { n: limit() })}</p>
    </div>
  </details>
}
