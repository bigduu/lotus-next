import { Orchestration } from "./Orchestration"
import { createMemo, Show } from "solid-js"
import type { JSX } from "@solidjs/web"
import type { ChatItem } from "@shared/types/chatMessages"
import { appStore } from "@shared/store/appStore/state"
import { isDefaultSupervisor } from "@/lib/supervisor"
import { createStoreSelector } from "../../state/createStoreSelector"
import { createUiText } from "../../shell/uiText"


function activity(chat: ChatItem): Parameters<ReturnType<typeof createUiText>>[0] | null {
  switch (chat.activity) {
    case "waiting_children": return "org_wait_children"
    case "waiting_user": return "org_wait_user"
    case "waiting_bash": return "org_wait_tool"
    case "running": return "running_1f0eb99b"
    case "terminal": return chat.lastRunStatus === "error" ? "failed_28384d7a" : "org_activity_ended"
    case "idle": return "org_activity_idle"
    default: return chat.isRunning ? "running_1f0eb99b" : null
  }
}

function role(chat: ChatItem) {
  if (isDefaultSupervisor(chat)) return "org_supervisor"
  if (chat.kind === "child") return "org_child"
  return "org_root"
}

export function Organization(props: {
  session: ChatItem
  header?: (role: string, activity?: string) => JSX.Element
}) {
  const text = createUiText()
  const projects = createStoreSelector(appStore, (state) => state.projects)
  const project = createMemo(() => {
    const id = props.session.config.projectId
    return id ? projects()[id] : undefined
  })
  const roleLabel = createMemo(() => text(role(props.session)))
  const activityLabel = createMemo(() => {
    const status = activity(props.session)
    return status ? text(status) : undefined
  })
  return <section class="inspector-row space-y-2" aria-label={text("org_scope")} data-organization>
    {props.header ? props.header(roleLabel(), activityLabel()) : (
      <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h3 class="text-sm font-semibold">{roleLabel()}</h3>
        <Show when={activityLabel()}>{(status) => <span class="text-xs text-muted-foreground">{status()}</span>}</Show>
      </div>
    )}
    <Show when={project()?.name}>{(name) => <p class="truncate text-xs text-muted-foreground">{name()}</p>}</Show>
    <Show when={props.session.kind === "child" && props.session.parentSessionId}>{(id) =>
      <p class="truncate text-xs text-muted-foreground" title={id()}>{text("org_parent")} · {id()}</p>
    }</Show>
    <Show when={props.session.runningChildCount}>{(count) =>
      <p class="text-xs text-muted-foreground">{text("org_child_count", { count: count() })}</p>
    }</Show>
    <Show when={!props.session.localTextChat}>
      <Orchestration session={props.session} />
    </Show>
  </section>
}
