import { batch, cleanup, computed, effect, keymap, signal, Text, View, type ViewRef } from "nsh"
import { Button, Card, PaneHeading, TextField, typography } from "../lotus-kit"
import { actorSnapshotLifecycle, type PublicActorSnapshotNode } from "../../src/services/chat/publicActorSnapshot"
import type { BranchSummary, SubagentFilter } from "../../src/services/chat/subagentList"
import { actorScope as identity } from "./ActorScope"
import { actorList } from "./ActorList"
import { actorObservation } from "./ActorObservation"
import { teamReport } from "./TeamReport"
import { TeamOverview } from "./TeamOverview"
import type { watchActorChanges } from "./ActorEvents"
import type { watchMessages } from "./BambooChat"
import { BambooResponseError } from "./BambooSession"
import { ChildTranscript } from "./ChildTranscript"
import type { Conversation } from "./conversation"
import { localize as l, text as tr } from "./preferences"
import { actorLabel, taskStatus } from "./WorkbenchLabels"
import { withPanel, requireRecord } from "./WorkbenchParts"

interface Orchestration {
  session_id: string
  process_v1?: { steps: { id: string; status: string; phase: string; criteria: number; evidence: number }[] }
}

type Props = { chat: Conversation; watch?: typeof watchActorChanges; messages?: typeof watchMessages }
const pageSize = 24
const filters = [
  ["all", "subagent_all"], ["running", "running_1f0eb99b"],
  ["attention", "subagent_attention"], ["completed", "completed_f28461bb"],
] as const

function summary(branch: BranchSummary, confirmed: boolean) {
  const count = tr("subagent_hidden_count").replace("{{n}}", String(branch.count))
  if (!confirmed) return count + " · " + tr("unconfirmed_c098e854")
  return [
    count, branch.approvals && tr("subagent_pending_approval") + " " + branch.approvals,
    branch.attention && tr("subagent_attention") + " " + branch.attention,
    branch.running && tr("running_1f0eb99b") + " " + branch.running,
  ].filter(Boolean).join(" · ")
}

function ActorSearch(p: { query: string; change(value: string): void; choose(): void }) {
  const focused = signal(false), composing = signal(false)
  effect(() => {
    if (focused() && !composing() && p.query) {
      cleanup(keymap.bind({ escape: () => p.change("") }, { when: "always", forFocus: true, overFocused: true }))
    }
  })
  return (
    <View class="flex-row items-center gap-2">
      <TextField variant="inline" testID="actor-search" accessibilityLabel={tr("inspector_search_actors")}
        placeholder={tr("inspector_search_actors")} value={p.query}
        onFocus={() => focused.set(true)} onBlur={() => focused.set(false)}
        onChange={e => p.change(e.value)} onCompositionChange={e => composing.set(e.composing)}
        onSubmit={() => { if (!composing() && p.query.trim()) p.choose() }} />
      <If when={!!p.query}>
        <Button compact id="actor-clear" label={tr("clear_search_b6f00afa")} onPress={() => p.change("")} />
      </If>
    </View>
  )
}

function status(n: PublicActorSnapshotNode) {
  const life = actorSnapshotLifecycle(n)
  const label = life === "unknown" ? tr("lifecycle_unknown_2217e6e4") : life === "unconfirmed" ? tr("org_unavailable")
    : life === "queued" ? tr("queued_d6f766f2") : life === "completed" ? tr("completed_f28461bb") : actorLabel(life)
  return [
    n.role === "root" ? tr("org_root") : tr("org_child"), label,
    n.logical_state === "active" && !n.activation ? tr("patrol_status_execution_unknown") : "",
    n.placement_class ? actorLabel(n.placement_class) : n.activation ? tr("actor_placement_not_reported") : "",
    n.local_task && n.local_task.state !== "running" ? actorLabel(n.local_task.state) : "",
  ].filter(Boolean).join(" · ")
}

export function Actors(p: Props) {
  return (
    <Each of={[identity(p.chat)]} key={id => id}>
      {id => (
        <If when={!!id()} else={<Text class={typography.muted}>{tr("agent_structure_cannot_be_confirmed_right_now_reload_st_2ba610a7")}</Text>}>
          <Inspector {...p} />
        </If>
      )}
    </Each>
  )
}
function Inspector(p: Props) {
  const io = withPanel(p.chat), scope = identity(p.chat)
  const current = () => !!scope && identity(p.chat) === scope
  const state = actorObservation(io, current, p.watch)
  const plan = signal<Orchestration | null>(null)
  effect(() => { if (!state.tree()) plan.set(null) })
  const requested = signal(0)
  const confirmed = () => !io.pending() && !state.updating() && !(state.manual() && state.tree()?.stream_cursor)
  const view = actorList(p.chat, scope, state.tree, state.selected)
  const team = teamReport(io, view.topology, () => current() && !(state.manual() && state.tree()?.stream_cursor), confirmed)
  const focus = signal("")
  const { rows, list } = view
  // A state change can remove a match without a keystroke. Drop both the
  // transcript and its subscription even if its ancestor remains in view.
  effect(() => {
    const id = state.selected()
    if (focus() && focus() !== id) focus.set("")
    if (id && !rows().some(row => row.match && row.node.actor_id === id)) state.select("")
  })
  function narrow(value: string, filter: SubagentFilter) {
    navigate(0)
    view.narrow(value, filter)
  }
  const pages = () => Math.max(1, Math.ceil(rows().length / pageSize))
  const page = computed(() => {
    const active = rows().findIndex(row => row.node.actor_id === state.selected())
    return active < 0 ? Math.min(requested(), pages() - 1) : Math.floor(active / pageSize)
  })
  function navigate(next: number) {
    state.select("")
    requested.set(next)
  }
  function toggle(id: string, folded: boolean) {
    navigate(page())
    view.toggle(id, folded)
  }
  function chooseMember(id: string) {
    if (!current() || !confirmed() || !team.data() || list()?.nodes.get(id)?.role !== "child") return
    batch(() => {
      if (!list()?.matched.has(id)) view.narrow("", "all")
      state.select(id)
      focus.set(id)
    })
  }
  function revoked(error: BambooResponseError) {
    if (!current() || !io.alive()) return
    state.invalidate()
    io.error.set(() => error.translate())
  }
  const process = () => io.run(async () => {
    plan.set(null)
    if (!current() || !state.tree()) return
    const result = await io.read<Orchestration>(io.url + "/orchestration").catch(error => {
      if (error instanceof BambooResponseError && [401, 403].includes(error.status)) revoked(error)
      throw error
    })
    requireRecord(result?.session_id === io.ref.session && (!result.process_v1 || Array.isArray(result.process_v1.steps)))
    if (current() && io.alive() && state.tree()) plan.set(result)
  })
  return (
    <View class="gap-2">
      <PaneHeading label={tr("agent_structure_4cf93237")} refresh={state.refresh} pending={io.pending()} error={io.error()} />
      <If when={!!state.tree()}>
        <Text class={typography.muted} testID="actor-count">
          {tr("subagent_count").replace("{{count}}", String((state.tree()?.nodes.length ?? 1) - 1))}
        </Text>
        <If when={state.manual()}>
          <Text class={typography.muted} testID="actor-manual">
            {l("实时更新不可用，请手动刷新。", "Live updates unavailable. Refresh manually.", "即時更新不可用，請手動重新整理。",
              "自動更新を利用できません。手動で更新してください。", "Mise à jour en direct indisponible. Actualisez manuellement.", "लाइव अपडेट उपलब्ध नहीं हैं। मैन्युअल रूप से रीफ़्रेश करें।")}
          </Text>
        </If>
        <If when={state.gap() && !io.pending() && !state.updating()}>
          <Text class={typography.muted} testID="actor-gap">{tr("there_is_a_gap_in_agent_events_state_was_reloaded_but_e_0c545fcb")}</Text>
        </If>
        <If when={(state.tree()?.nodes.length ?? 0) > 1}>
          <TeamOverview team={team} view={view} status={status} confirmed={confirmed()} choose={chooseMember} />
        </If>
        <If when={(state.tree()?.nodes.length ?? 0) > 5 || !!list()?.narrowed}>
          <ActorSearch query={view.query()} change={value => narrow(value, view.filter())}
            choose={() => {
              const matches = list()?.matches
              if (matches?.length !== 1) return
              const id = matches[0].actorId
              if (rows().some(r => r.node.actor_id === id)) state.select(id)
            }} />
          <View class="flex-row flex-wrap gap-1">
            <Each of={filters} key={item => item[0]}>
              {item => {
                const kind = () => item()[0], active = () => view.filter() === kind()
                return <Button compact id={"actor-filter-" + kind()} variant={active() ? "primary" : "outline"}
                  label={tr(item()[1]) + " " + (list()?.counts[kind()] ?? 0)}
                  onPress={() => narrow(view.query(), active() ? "all" : kind())} />
              }}
            </Each>
          </View>
        </If>
        <If when={(list()?.branches.size ?? 0) > 1}>
          <Button compact id="actor-fold-all"
            label={tr(view.anyFolded() ? "subagent_expand_all" : "subagent_fold_branches")}
            onPress={() => batch(() => { view.toggleAll(); navigate(0) })} />
        </If>
        <If when={!!list()?.narrowed && !list()?.matches.length}>
          <Text testID="actors-empty" class={typography.muted}>{tr("no_matching_subagents")}</Text>
        </If>
        <If when={pages() > 1}>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button compact id="actors-previous" label={tr("subagent_previous_page")} disabled={page() < 1}
              onPress={() => navigate(page() - 1)} />
            <Text class={typography.muted}>{(page() + 1) + " / " + pages()}</Text>
            <Button compact id="actors-next" label={tr("subagent_next_page")} disabled={page() + 1 >= pages()}
              onPress={() => navigate(page() + 1)} />
          </View>
        </If>
      </If>
      <Each of={rows().slice(page() * pageSize, (page() + 1) * pageSize)} key={row => row.node.actor_id}>
        {row => {
          const n = () => row().node, id = () => n().actor_id
          const branch = () => list()?.branches.get(id())
          const chosen = () => row().match && state.selected() === id()
          let trigger: ViewRef | undefined
          effect(() => {
            if (!chosen() || focus() !== id()) return
            const frame = requestAnimationFrame(() => {
              if (!current() || !chosen() || focus() !== id()) return
              trigger?.focus()
              trigger?.reveal({ vertical: "center", animated: false })
              focus.set("")
            })
            cleanup(() => cancelAnimationFrame(frame))
          })
          return (
            <Card variant="panel" style={{ marginLeft: Math.min(n().depth, 4) * 10 }}>
              <Text class={typography.subtitle}>{n().title || id()}</Text>
              <Text class={typography.muted} testID={"actor-status-" + id()}>{status(n())}</Text>
              <If when={confirmed() && !!team.labels().get(id())}>
                <Text testID={"actor-contribution-" + id()} class={typography.muted}>{team.labels().get(id())}</Text>
              </If>
              <Text class={typography.muted}>{id()}</Text>
              <If when={!!n().parent_actor_id}>
                <Text class={typography.muted}>{tr("team_parent").replace("{{parent}}", n().parent_actor_id ?? "")}</Text>
              </If>
              <If when={confirmed() && !!view.pending()?.has(id())}>
                <Text class={typography.subtitle}>{tr("subagent_pending_approval")}</Text>
              </If>
              <If when={row().folded && !!branch()}>
                <Text class={typography.muted} testID={"actor-hidden-" + id()}>{branch() ? summary(branch()!, confirmed()) : ""}</Text>
              </If>
              <View class="flex-row flex-wrap gap-2">
                <If when={!!branch()}>
                  <Button compact id={"actor-fold-" + id()}
                    label={(row().folded ? tr("expand_00bd3960") : tr("collapse_afd4b783")) + " · " + (branch()?.count ?? 0)}
                    onPress={() => toggle(id(), !row().folded)} />
                </If>
                <If when={row().match}>
                  <Button compact id={"child-messages-" + id()} disabled={(io.pending() || state.updating()) && !chosen()}
                    focusRef={ref => { trigger = ref }}
                    label={chosen() ? tr("collapse_afd4b783") : tr("subagent_open_messages")}
                    onPress={() => state.select(chosen() ? "" : id())} />
                </If>
              </View>
              <If when={chosen()}>
                <ChildTranscript chat={p.chat} id={id()} title={n().title || id()} revoked={revoked} watch={p.messages} />
              </If>
            </Card>
          )
        }}
      </Each>
      <Button
        compact
        id="process-plan"
        label={l(
          "查看编排进度",
          "View orchestration progress",
          "檢視編排進度",
          "実行計画の進捗を表示",
          "Voir la progression de l’orchestration",
          "ऑर्केस्ट्रेशन की प्रगति देखें",
        )}
        disabled={io.pending() || !state.tree()}
        onPress={process}
      />
      <If when={!!plan() && !plan()?.process_v1?.steps.length}>
        <Text class={typography.muted}>
          {l(
            "暂无流程计划",
            "No process plan",
            "暫無流程計畫",
            "実行計画はありません",
            "Aucun plan d’exécution",
            "अभी कोई प्रक्रिया योजना नहीं है",
          )}
        </Text>
      </If>
      <Each of={plan()?.process_v1?.steps ?? []} key={(s) => s.id}>
        {(s) => (
          <Card variant="panel">
            <Text class={typography.subtitle}>{s().id + "   ·   " + taskStatus(s().status)}</Text>
            <Text class={typography.body}>{actorLabel(s().phase)}</Text>
            <Text class={typography.muted}>
              {l("条件", "Criteria", "條件", "条件", "Critères", "शर्तें") +
                " " +
                s().criteria +
                "   ·   " +
                l("证据", "Evidence", "證據", "証拠", "Preuves", "प्रमाण") +
                " " +
                s().evidence}
            </Text>
          </Card>
        )}
      </Each>
    </View>
  )
}
