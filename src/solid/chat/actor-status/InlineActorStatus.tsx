import { AlertCircle, ArrowRight, Bot, Check, ChevronRight, Container, Monitor, Server } from "@lucide/solid"
import { createMemo, createSignal, createUniqueId, For, Match, Show, Switch } from "solid-js"

import { cn } from "@/lib/utils"
import type { SubAgentCard } from "@services/chat/actorInlineStatus"
import type { SessionPlacement } from "@services/chat/AgentService"
import { compareRfc3339Instants } from "@shared/utils/compareRfc3339Instants"

import { createUiText } from "../../shell/uiText"
import { createStatusMotion } from "../../ui/statusMotion"
import { Badge } from "../../ui/badge"
import { Button } from "../../ui/button"
import { agentDisplayName } from "../../workbench/subagents/actorLabels"
import { statusLabel, statusOf } from "./actorStatusLabel"
import type { createInlineActorStatus } from "./createInlineActorStatus"

export type InlineActorStatus = ReturnType<typeof createInlineActorStatus>

type Status = keyof typeof statusLabel
const FINISHED_CARDS_PER_PAGE = 20
const finishedStatuses = new Set<Status>(["done", "error", "cancelled", "retired"])

function Placement(props: { placement: SessionPlacement }) {
  const text = createUiText()
  return (
    <Badge variant="outline" title={text("running_on_caee1687", { v0: props.placement.kind, v1: props.placement.host })}
      class={cn("max-w-32 shrink-0 gap-1 font-normal text-muted-foreground",
        props.placement.kind !== "local" && "border-transparent bg-blue-500/15 text-blue-600 dark:text-blue-400")}>
      <Switch fallback={<Monitor />}>
        <Match when={props.placement.kind === "ssh"}><Server /></Match>
        <Match when={props.placement.kind === "docker"}><Container /></Match>
      </Switch>
      <span class="truncate">{props.placement.kind} · {props.placement.host}</span>
    </Badge>
  )
}

function InlineActorCard(props: {
  id: string
  unconfirmed?: boolean
  actor: SubAgentCard
  onOpen?: (id: string) => void
}) {
  const text = createUiText()
  const metadataId = createUniqueId()
  const status = createMemo(() => statusOf(props.actor.status))
  const bindStatus = createStatusMotion(() => {
    if (props.unconfirmed || status() === "unknown") return
    if (status() === "running") return "running"
    return status() === "done" ? "done" : "waiting"
  })
  const title = () => props.actor.title || text("sub_agent_acd37b4c")
  return (
    <article data-subagent-id={props.id} data-subagent-status={status()}
      class={cn("w-full overflow-hidden rounded-lg text-left transition-colors",
        status() === "running" && "bg-primary/5")}>
      <button type="button" disabled={!props.onOpen}
        aria-label={props.onOpen ? text("subagent_open_conversation", { title: title() }) : undefined}
        aria-describedby={props.onOpen ? metadataId : undefined}
        onClick={() => props.onOpen?.(props.id)}
        class="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left enabled:cursor-pointer enabled:hover:bg-accent/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <span ref={bindStatus} aria-hidden="true" class="flex size-3.5 shrink-0 items-center justify-center">
          <Switch fallback={<AlertCircle class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}>
            <Match when={status() === "running"}><span class="activity-pulse" aria-hidden="true" /></Match>
            <Match when={status() === "error"}><AlertCircle class="size-3.5 shrink-0 text-destructive" aria-hidden="true" /></Match>
            <Match when={status() === "done"}><Check class="size-3.5 shrink-0 text-emerald-500" aria-hidden="true" /></Match>
          </Switch>
        </span>
        <Bot class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span title={title()} class="actor-title min-w-0 flex-1 truncate text-sm font-medium">{agentDisplayName(title())}</span>
        <span id={metadataId} class="actor-meta flex shrink-0 items-center gap-2">
          <Show when={props.actor.placement?.host ? props.actor.placement : undefined}>
            {(placement) => <Placement placement={placement()} />}
          </Show>
          <span class="text-xs text-muted-foreground">{text(statusLabel[status()])}</span>
        </span>
        <Show when={props.onOpen}>
          <ArrowRight aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
        </Show>
      </button>
    </article>
  )
}

export function InlineActorGroup(props: {
  agents?: Record<string, SubAgentCard>
  onOpen?: (id: string) => void
  unconfirmed?: boolean
  originUnconfirmed?: boolean
}) {
  const text = createUiText()
  const ids = createMemo(() => Object.keys(props.agents ?? {}))
  const finished = createMemo(() => {
    const agents = props.agents ?? {}
    const dated: { id: string; createdAt: string }[] = []
    const undated: string[] = []
    for (const id of ids()) {
      const agent = agents[id]
      if (!finishedStatuses.has(statusOf(agent.status))) continue
      const createdAt = agent.createdAt
      if (createdAt && Number.isFinite(Date.parse(createdAt))) dated.push({ id, createdAt })
      else undated.push(id)
    }
    dated.sort((left, right) => compareRfc3339Instants(right.createdAt, left.createdAt))
    const ordered = [...dated.map(({ id }) => id), ...undated]
    return { ordered, ids: new Set(ordered) }
  })
  const [navigation, setNavigation] = createSignal<{ pageIndex: number; focusedCard?: string }>({ pageIndex: 0 })
  const pageCount = createMemo(() => Math.max(1, Math.ceil(finished().ordered.length / FINISHED_CARDS_PER_PAGE)))
  // A lifecycle change can move the focused card into a finished page.
  const page = createMemo(() => {
    const { pageIndex, focusedCard } = navigation()
    const focusedIndex = focusedCard === undefined ? -1 : finished().ordered.indexOf(focusedCard)
    return focusedIndex >= 0
      ? Math.floor(focusedIndex / FINISHED_CARDS_PER_PAGE)
      : Math.min(pageIndex, pageCount() - 1)
  })
  const showPage = (pageIndex: number, focusedCard?: string) => setNavigation({ pageIndex, focusedCard })
  const visibleIds = createMemo(() => {
    if (pageCount() === 1) return ids()
    const first = page() * FINISHED_CARDS_PER_PAGE
    const { ordered, ids: finishedIds } = finished()
    const onPage = new Set(ordered.slice(first, first + FINISHED_CARDS_PER_PAGE))
    return ids().filter((id) => !finishedIds.has(id) || onPage.has(id))
  })
  return (
    <Show when={ids().length}>
      <div class="flex justify-start" data-subagent-group="">
        <div class="ml-1 w-full max-w-[85%] space-y-1.5 border-l-2 border-border/60 pl-3"
          onFocusIn={(event) => {
            const card = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-subagent-id]") : null
            showPage(page(), card?.dataset.subagentId)
          }}
          onFocusOut={(event) => {
            if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) showPage(page())
          }}>
          <div class="text-xs font-medium text-muted-foreground">
            {props.originUnconfirmed ? text("subagent_count", { count: ids().length }) : text("subagent_delegation", { count: ids().length })}
          </div>
          <Show when={props.originUnconfirmed}><p class="text-xs text-muted-foreground">{text("subagent_origin_unknown")}</p></Show>
          <Show when={pageCount() > 1}>
            <nav aria-label={text("subagent_finished_pages")} class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground" data-subagent-pages="">
              <Button type="button" variant="ghost" size="sm" data-subagent-page-previous=""
                disabled={page() === 0} onClick={() => showPage(page() - 1)}>
                {text("subagent_previous_page")}
              </Button>
              <span aria-live="polite">{text("subagent_finished_page", { page: page() + 1, pages: pageCount() })}</span>
              <Button type="button" variant="ghost" size="sm" data-subagent-page-next=""
                disabled={page() + 1 === pageCount()} onClick={() => showPage(page() + 1)}>
                {text("subagent_next_page")}
              </Button>
            </nav>
          </Show>
          <For each={visibleIds()} keyed={(id) => id}>{(id) => <InlineActorCard id={id()} actor={props.agents![id()]} unconfirmed={props.unconfirmed} onOpen={props.onOpen} />}</For>
        </div>
      </div>
    </Show>
  )
}

export function InlineActorPrefix(props: { status: InlineActorStatus; onOpen?: (id: string) => void }) {
  const text = createUiText()
  const [expanded, setExpanded] = createSignal(false)
  const [showRecords, setShowRecords] = createSignal(false)
  const group = () => props.status.groups()
  const count = createMemo(() => Object.keys(group().folded).length)
  // Do not infer an origin from a missing execution status. Only tuck
  // unavailable records away when there is an anchored delegation to show.
  const unplaced = createMemo(() => {
    const visible: Record<string, SubAgentCard> = Object.create(null)
    const history: Record<string, SubAgentCard> = Object.create(null)
    const current = group()
    for (const [id, actor] of Object.entries(current.unplaced)) {
      if (current.byOrigin.size && actor.status === "unconfirmed") history[id] = actor
      else visible[id] = actor
    }
    return { visible, history, count: Object.keys(history).length }
  })
  return (
    <div class="flex w-full flex-col gap-2 empty:hidden">
      <Show when={count() > 0}>
        <div data-cleared-subagents="">
          <button type="button" data-cleared-subagents-toggle="" aria-expanded={expanded() ? "true" : "false"}
            onClick={() => setExpanded((previous) => !previous)}
            class="flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-muted-foreground hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight aria-hidden="true" class={cn("size-3 shrink-0 text-muted-foreground transition-transform", expanded() && "rotate-90")} />
            <span data-cleared-subagents-brief="" class="min-w-0 truncate">
              {group().hasUnconfirmedAge ? `${text("subagents_76d97a95")}${count()})` : text("cleared_session_subagents", { count: count() })}
            </span>
          </button>
          <Show when={expanded()}><InlineActorGroup agents={group().folded} onOpen={props.onOpen} unconfirmed={!props.status.motionReady()} originUnconfirmed /></Show>
        </div>
      </Show>
      <InlineActorGroup agents={unplaced().visible} onOpen={props.onOpen} unconfirmed={!props.status.motionReady()} originUnconfirmed />
      <Show when={unplaced().count > 0}>
        <details data-subagent-records="" onToggle={event => setShowRecords(event.currentTarget.open)}>
          <summary class="cursor-pointer rounded-lg px-2 py-1 text-xs text-muted-foreground hover:bg-accent/50">
            {text("subagent_other_records", { count: unplaced().count })}
          </summary>
          <Show when={showRecords()}>
            <InlineActorGroup agents={unplaced().history} onOpen={props.onOpen} unconfirmed={!props.status.motionReady()} originUnconfirmed />
          </Show>
        </details>
      </Show>
    </div>
  )
}

export function InlineActorNotice(props: { status: InlineActorStatus }) {
  const text = createUiText()
  return <Show when={props.status.error()}>{(error) => (
    <div class="chat-column pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-end">
      <div role="status" class="pointer-events-auto flex max-w-full flex-wrap items-center gap-1 rounded-md border bg-popover px-2 py-1 text-xs text-muted-foreground shadow-sm"
        data-subagent-error="">
        <span>{error()}</span>
        <Button variant="ghost" size="sm" onClick={() => void props.status.refresh()}>{text("subagent_refresh")}</Button>
      </div>
    </div>
  )}</Show>
}
