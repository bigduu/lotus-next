import { ChartColumn, ChevronDown, RefreshCw } from "@lucide/solid"
import { createEffect, createMemo, createSignal, For, onCleanup, onSettled, Show } from "solid-js"
import type { ActorTreeData } from "@services/chat/actorTreeView"
import { contributionKinds, getTeamOverview, type TeamOverviewData } from "@services/chat/teamOverview"
import { createUiLocale, createUiText } from "../../shell/uiText"
import { Button } from "../../ui/button"
import { actorColor } from "./ActorAvatar"
import { actorLifecycleLabel, actorTitle } from "./actorLabels"

interface Props {
  unconfirmed?: boolean
  approvalId?: string
  topology: ActorTreeData
  onContributions?: (entries: ReadonlyMap<string, string> | undefined) => void
  onSelect: (id: string) => void
}

export function TeamOverview(props: Props) {
  const text = createUiText()
  const [open, setOpen] = createSignal(false)
  const members = createMemo(() => Object.values(props.topology.byId))
  const running = () => members().filter(node => node.lifecycle === "running" && node.actorId !== props.approvalId).length

  return (
    // Preserve the last confirmed layout across stream gaps, including an
    // expanded report. The adjacent snapshot notice explains the pause.
    <section class="mx-3 flex shrink-0 flex-col overflow-hidden border-t py-2" style={{ "max-height": "45%" }}
      inert={props.unconfirmed} aria-busy={props.unconfirmed ? "true" : "false"} data-team-overview="">
      <Button variant="ghost" size="sm" class="h-auto w-full flex-wrap justify-start gap-1.5 py-2 text-xs"
        aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
        <ChartColumn aria-hidden="true" />
        {text("team_usage")}
        <span class="ml-auto font-normal text-muted-foreground" style={{ visibility: props.unconfirmed ? "hidden" : undefined }}>{text("team_members", { members: members().length, running: running() })}</span>
        <ChevronDown class={open() ? "size-4 rotate-180" : "size-4"} aria-hidden="true" />
      </Button>
      <Show when={open()}><TeamDetails {...props} /></Show>
    </section>
  )
}

function TeamDetails(props: Props) {
  const text = createUiText()
  const locale = createUiLocale()
  const number = createMemo(() => new Intl.NumberFormat(locale()))
  const [report, setReport] = createSignal<{ scope: string; data: TeamOverviewData } | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [revision, refresh] = createSignal(0)
  // Compact navigation keeps the report mounted to preserve its scroll position.
  // Follow the actual box so resizing the workbench also pauses or resumes reads.
  const [hidden, setHidden] = createSignal(false)
  let details!: HTMLDivElement
  onSettled(() => {
    const observer = new ResizeObserver(([entry]) => setHidden(entry.contentRect.width === 0))
    observer.observe(details)
    return () => observer.disconnect()
  })
  // Tree status can change rapidly. Refresh costs separately from lifecycle events.
  const scope = createMemo(() => JSON.stringify(Object.values(props.topology.byId).map(n => [n.actorId, n.parentActorId])))
  const current = () => report()?.scope === scope() ? report()?.data : undefined
  // Share only the already authorized, categorized board counts. Neither an
  // activation outcome nor the presence of a member is evidence of a result.
  const labels = createMemo(() => {
    const entries = new Map<string, string>()
    for (const member of current()?.members ?? []) {
      const summary = contributionKinds.flatMap(kind => {
        const n = member.contribution?.counts[kind]
        return n ? [text(`team_${kind}`, { n })] : []
      }).join(" · ")
      if (summary) entries.set(member.id, summary)
    }
    return entries
  })
  createEffect(() => props.unconfirmed || hidden() || loading() ? undefined : labels(),
    entries => { props.onContributions?.(entries) })
  onCleanup(() => props.onContributions?.(undefined))
  createEffect(() => [scope(), revision(), props.unconfirmed || hidden()] as const, ([key, , paused]) => {
    if (paused) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    async function read() {
      setLoading(true)
      const data = await getTeamOverview(props.topology, controller.signal)
      if (controller.signal.aborted || scope() !== key) return
      setReport({ scope: key, data })
      setLoading(false)
      timer = setTimeout(() => void read(), 30_000)
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  })

  return (
    <div ref={element => { details = element }} class="min-h-0 overflow-y-auto overscroll-contain px-2.5 pb-2 text-xs tabular-nums"
      aria-busy={loading() ? "true" : "false"}>
      <Show when={current()} fallback={<p role="status">{text("loading_4927a53b")}</p>}>{report => (
        <>
          <div class="flex items-center justify-between gap-2 border-t py-1.5">
            <span class="min-w-0 wrap-anywhere text-muted-foreground">
              <Show when={report().total !== null} fallback={text("team_usage_missing")}>
                <strong class="text-foreground">{text("team_tokens", { tokens: number().format(report().total!) })}</strong>
                {" · "}{text("team_coverage", { covered: report().covered, members: report().members.length })}
              </Show>
            </span>
            <Button size="icon" variant="ghost" class="size-7" disabled={loading()} aria-label={text("team_refresh")}
              onClick={() => refresh(value => value + 1)}><RefreshCw aria-hidden="true" /></Button>
          </div>
          <Show when={(report().total ?? 0) > 0}>
            <div aria-hidden="true" class="mb-2 flex h-1.5 overflow-hidden rounded-full">
              <For each={report().members} keyed={member => member.id}>{member =>
                <span class="rounded-full" style={{ flex: member().tokens ?? 0,
                  background: member().id === props.topology.rootActorId ? "var(--workspace-accent, var(--primary))" : actorColor(member().id) }} />
              }</For>
            </div>
          </Show>
          <p class="pb-1 text-muted-foreground">{text("team_scope")}</p>
          <Show when={!report().boardAvailable}><p class="pb-1 text-muted-foreground">{text("team_board_missing")}</p></Show>
          <ul class="divide-y">
            <For each={report().members} keyed={row => row.id}>{row => {
              const node = () => props.topology.byId[row().id]
              const parent = () => node().parentActorId
              const notes = () => row().contribution
              return (
                <li class="space-y-1 py-2">
                  <div class="flex items-baseline justify-between gap-2">
                    <Show when={parent()} fallback={<strong class="truncate">{actorTitle(node(), text)}</strong>}>
                      <button type="button" class="truncate text-left font-medium text-primary hover:underline" title={actorTitle(node(), text)}
                        onClick={() => props.onSelect(row().id)}>{actorTitle(node(), text)}</button>
                    </Show>
                    <span class="shrink-0">{row().tokens === null ? text("team_usage_missing")
                      : text("team_tokens", { tokens: number().format(row().tokens!) })}</span>
                  </div>
                  <Show when={row().tokens !== null && (report().total ?? 0) > 0}>
                    <div aria-hidden="true" class="h-1.5 overflow-hidden rounded-full bg-muted">
                      <div class="h-full rounded-full" style={{ background: parent() ? actorColor(row().id) : "var(--workspace-accent, var(--primary))", width: `${100 * row().tokens! / report().total!}%` }} />
                    </div>
                  </Show>
                  <p class="flex gap-1 text-muted-foreground">
                    <span class="shrink-0">{props.approvalId === row().id ? text("subagent_pending_approval") : actorLifecycleLabel(node(), text)}</span>
                    <Show when={notes()?.state === "waiting"}> · {text("team_waiting")}</Show>
                    <Show when={notes()?.state === "retired"}> · {text("team_retired")}</Show>
                    <Show when={parent()}>{id => <span class="truncate">· {text("team_parent", { parent: actorTitle(props.topology.byId[id()], text) })}</span>}</Show>
                  </p>
                  <Show when={report().boardAvailable}>
                    <p class="text-muted-foreground">{notes() ? labels().get(row().id) ?? text("team_empty") : text("team_board_missing")}</p>
                  </Show>
                </li>
              )
            }}</For>
          </ul>
        </>
      )}</Show>
    </div>
  )
}
