import { LinkedMarkdown } from "./LinkActions"
import { cleanup, computed, signal, View, Text } from "nsh"
import { PaneHeading, typography } from "../lotus-kit"
import { watchMessages } from "./BambooChat"
import { BambooResponseError } from "./BambooSession"
import type { Conversation } from "./conversation"
import {
  applyMessageChannelControl,
  applyMessageChannelEvent,
  applyMessageHistory,
  emptyMessageTranscript,
  messageTranscriptToUi,
  parseMessageHistory,
} from "./messageProjection"
import { PanelError, withPanel, safeId } from "./WorkbenchParts"
import { localize as l, text as tr } from "./preferences"

/** Mounted only for a child in the current Root's validated actor tree. */
export function ChildTranscript(p: { chat: Conversation; id: string; title: string;
  revoked: (error: BambooResponseError) => void; watch?: typeof watchMessages }) {
  const io = withPanel(p.chat),
    session = p.id
  const state = signal(emptyMessageTranscript()),
    truncated = signal(false),
    reconnecting = signal(false)
  const rows = computed(() => messageTranscriptToUi(state()))
  let again = false,
    disposed = false
  const alive = () => !disposed && io.alive() && p.id === session
  async function reload() {
    if (!alive()) return
    if (io.pending()) {
      again = true
      return
    }
    do {
      again = false
      await io.run(async () => {
        const rev = state().reconcileRevision
        const raw = await io.read<unknown>(io.root + "sessions/" + safeId(session) + "/history?projection=messages", {
          cache: "no-store",
        }).catch(error => {
          if (alive() && error instanceof BambooResponseError && [401, 403, 404].includes(error.status)) p.revoked(error)
          throw error
        })
        if (!alive()) return
        let page: ReturnType<typeof parseMessageHistory>
        try {
          page = parseMessageHistory(session, raw)
        } catch {
          throw new PanelError(() =>
            l(
              "无法核对会话历史",
              "Could not verify session history.",
              "無法核對會話記錄",
              "セッション履歴を確認できません。",
              "Impossible de vérifier l’historique de la session.",
              "सत्र के इतिहास की पुष्टि नहीं हुई।",
            ),
          )
        }
        state.update((s) => applyMessageHistory(s, page, rev))
        truncated.set(page.truncated)
        if (state().needsReconcile) again = true
      })
    } while (alive() && again)
  }
  const unsubscribe = (p.watch ?? watchMessages)(
    { ...io.ref, session },
    {
      event: (e) => {
        if (!alive() || e.type === "activity") return
        state.update((s) => applyMessageChannelEvent(s, e))
        if (state().needsReconcile) void reload()
      },
      control: (c) => {
        if (alive()) {
          state.update((s) => applyMessageChannelControl(s, c))
          if (c.type !== "gap" || !io.pending()) void reload()
        }
      },
      status: (_ready, notice) => {
        if (alive()) reconnecting.set(!!notice)
      },
      resync: () => void reload(),
    },
    false,
  )
  cleanup(() => {
    disposed = true
    unsubscribe()
  })
  void reload()
  return (
    <View class="gap-2 rounded-xl border border-border p-3">
      <PaneHeading
        label={p.title}
        refresh={() => void reload()}
        pending={io.pending()}
        error={io.error() || (reconnecting() ? tr("connection_lost_reconnecting_7ea3f97f") : "")}
      />
      <If when={truncated()}>
        <Text class={typography.muted}>
          {l(
            "仅显示最近的消息",
            "Recent messages only",
            "僅顯示近期訊息",
            "最近のメッセージのみ",
            "Messages récents uniquement",
            "केवल हाल के संदेश",
          )}
        </Text>
      </If>
      <If when={!rows().length && !io.pending() && !io.error()}>
        <Text class={typography.muted}>{tr("discussion_guest_empty")}</Text>
      </If>
      <Each of={rows()} key={(row) => row.id}>
        {(row) => (
          <View class="gap-1 border-t border-border pt-2">
            <Text class={typography.muted}>{row().role === "user" ? tr("workflow_picker_source_user") : p.title}</Text>
            <LinkedMarkdown
              id={"child-" + row().id}
              chat={p.chat}
              content={row().content}
              streaming={state().live.some((m) => m.id === row().id)}
            />
          </View>
        )}
      </Each>
    </View>
  )
}
