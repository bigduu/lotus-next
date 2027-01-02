import { computed, locale, signal, Text, View } from "nsh"
import { Button, focusRing, IconButton, typography } from "../lotus-kit"
import { teamMetricsLimit } from "../../src/services/chat/teamProjection"
import type { PublicActorSnapshotNode } from "../../src/services/chat/publicActorSnapshot"
import type { actorList } from "./ActorList"
import type { teamReport } from "./TeamReport"
import { localize as l, text as tr } from "./preferences"

type Props = {
  team: ReturnType<typeof teamReport>
  view: ReturnType<typeof actorList>
  confirmed: boolean
  status(node: PublicActorSnapshotNode): string
  choose(id: string): void
}

function coverageHint() {
  return l(
    "仅匹配最近 {{limit}} 条会话用量记录。会话完成不代表成果已验证。",
    "Only the latest {{limit}} session usage records are matched. A completed session does not imply verified results.",
    "僅比對最近 {{limit}} 筆對話用量紀錄。對話完成不代表成果已驗證。",
    "直近 {{limit}} 件のセッション使用量のみを照合します。セッションの完了は成果の検証を意味しません。",
    "Seuls les {{limit}} derniers relevés de session sont pris en compte. Une session terminée ne garantit pas la validation des résultats.",
    "केवल हाल के {{limit}} सत्रों के उपयोग रिकॉर्ड मिलाए जाते हैं। सत्र पूरा होने का अर्थ परिणामों का सत्यापन नहीं है।",
  ).replace("{{limit}}", String(teamMetricsLimit))
}

export function TeamOverview(p: Props) {
  const { team, view } = p
  const summary = computed(() => {
    if (!p.confirmed) return tr("unconfirmed_c098e854")
    const members = Object.values(view.topology()?.byId ?? {})
    const running = members.filter(n => n.lifecycle === "running" && !view.pending()?.has(n.actorId))
    return tr("team_members").replace("{{members}}", String(members.length)).replace("{{running}}", String(running.length))
  })
  return (
    <View class="rounded-xl border border-border bg-card p-2 gap-2">
      <View testID="team-toggle" accessible focusable role="button" focusStyle={focusRing()}
        class="min-h-9 flex-row items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent"
        accessibilityLabel={tr("team_usage") + " · " + summary()} accessibilityState={{ expanded: team.open() }}
        disabled={!team.open() && !p.confirmed} onPress={() => team.open.set(!team.open())}>
        <Text class={typography.muted}>{team.open() ? "⌄" : "›"}</Text>
        <View class="flex-1 gap-1">
          <Text class={typography.subtitle}>{tr("team_usage")}</Text>
          <Text class={typography.muted}>{summary()}</Text>
        </View>
      </View>
      <If when={team.open()}>
        <TeamDetails {...p} />
      </If>
    </View>
  )
}

const pageSize = 5
function TeamDetails(p: Props) {
  const { team, view } = p
  const number = computed(() => new Intl.NumberFormat(locale()))
  const tokens = (n: number | null) => n === null ? tr("team_usage_missing") : tr("team_tokens").replace("{{tokens}}", number().format(n))
  const requested = signal(0)
  const data = () => p.confirmed ? team.data() : undefined
  const pages = () => Math.ceil((data()?.members.length ?? 0) / pageSize)
  const page = () => Math.min(requested(), Math.max(0, pages() - 1))
  const members = () => data()?.members.slice(page() * pageSize, (page() + 1) * pageSize) ?? []
  const coverage = () => tr("team_coverage").replace("{{members}}", String(data()?.members.length ?? 0))
    .replace("{{covered}}", String(data()?.covered ?? 0))
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2">
        <View class="flex-1 gap-1">
          <If when={!!data()}>
            <Text testID="team-total" class={typography.subtitle}>{tokens(data()?.total ?? null)}</Text>
            <Text class={typography.muted}>{coverage()}</Text>
          </If>
          <If when={p.confirmed && team.loading()}>
            <Text class={typography.muted}>{tr("loading_4927a53b")}</Text>
          </If>
          <If when={!!team.denied()}>
            <Text testID="team-denied" class={typography.muted}>{team.denied()?.translate()}</Text>
            <Text class={typography.muted}>{l(
              "请核对所有者权限后刷新。", "Check owner access and refresh.",
              "請確認擁有者權限後重新整理。", "所有者権限を確認して更新してください。",
              "Vérifiez les droits du propriétaire et actualisez.", "स्वामी की अनुमति जाँचकर रीफ़्रेश करें।",
            )}</Text>
          </If>
        </View>
        <IconButton id="team-refresh" icon="refresh" label={tr("team_refresh")} disabled={!p.confirmed || team.loading()}
          onPress={team.refresh} />
      </View>
      <If when={!!data()}>
        <Text class={typography.muted}>{coverageHint() + " " + tr("team_scope")}</Text>
        <If when={!data()?.boardAvailable}>
          <Text testID="team-board-missing" class={typography.muted}>{tr("team_board_missing")}</Text>
        </If>
        <If when={pages() > 1}>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button compact id="team-previous" label={tr("subagent_previous_page")} disabled={page() < 1}
              onPress={() => requested.set(page() - 1)} />
            <Text class={typography.muted}>{(page() + 1) + " / " + pages()}</Text>
            <Button compact id="team-next" label={tr("subagent_next_page")} disabled={page() + 1 >= pages()}
              onPress={() => requested.set(page() + 1)} />
          </View>
        </If>
        <Each of={members()} key={row => row.id}>
          {row => {
            const id = () => row().id, node = () => view.list()?.nodes.get(id())
            const parent = () => node()?.parent_actor_id
            const child = () => node()?.role === "child"
            const title = () => node()?.title && node()?.title !== id() ? node()?.title + " · " + id() : id()
            const status = () => {
              const n = node(), mode = row().contribution?.state
              if (!n) return ""
              return [
                view.pending()?.has(id()) ? tr("subagent_pending_approval") : p.status(n),
                mode === "waiting" ? tr("team_waiting") : mode === "retired" ? tr("team_retired") : "",
                parent() ? tr("team_parent").replace("{{parent}}", () => parent()!) : "",
              ].filter(Boolean).join(" · ")
            }
            return (
              <View class="gap-1 border-t border-border pt-2">
                <If when={child()} else={<Text class={typography.subtitle}>{title()}</Text>}>
                  <View testID={"team-member-" + id()} accessible focusable role="button" focusStyle={focusRing()}
                    class="min-h-8 justify-center rounded-lg hover:bg-accent"
                    accessibilityLabel={tr("subagent_open_messages") + " · " + title()} onPress={() => p.choose(id())}>
                    <Text class="text-sm font-medium text-primary">{title() + " ›"}</Text>
                  </View>
                </If>
                <Text class={typography.body}>{tokens(row().tokens)}</Text>
                <If when={row().tokens !== null && (data()?.total ?? 0) > 0}>
                  <View class="h-1.5 rounded-full bg-muted overflow-hidden">
                    <View testID={"team-share-" + id()} class="h-full rounded-full bg-primary"
                      style={{ width: `${100 * (row().tokens ?? 0) / (data()?.total || 1)}%` }} />
                  </View>
                </If>
                <Text testID={"team-status-" + id()} class={typography.muted}>{status()}</Text>
                <If when={data()?.boardAvailable && !team.loading()}>
                  <Text class={typography.muted}>
                    {row().contribution ? team.labels().get(id()) ?? tr("team_empty") : tr("team_board_missing")}
                  </Text>
                </If>
              </View>
            )
          }}
        </Each>
      </If>
    </View>
  )
}
