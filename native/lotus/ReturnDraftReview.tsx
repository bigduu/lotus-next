import { cleanup, effect, signal, Text, untracked, View } from "nsh"
import { Button, Checkbox } from "../lotus-kit"
import type { Conversation } from "./conversation"
import { inspectDiscussionDrafts } from "./DiscussionRecovery"
import { roomFeature } from "./DiscussionService"
import { drafts, forProfile } from "./LocalRecovery"
import { handoffText as t } from "./locales/handoff"
import { safeId } from "./ProjectService"

type RecordView = {
  kind: "chatDraft" | "roomDraft"
  resource: string
  actor: string
  text: string
  ids: string[]
  pending: boolean
}

// This read never opens a session, posts a message, or removes the local
// record. Keep the revision in memory only, including delivery and recipients.
async function inspect(origin: string, profile: string) {
  const [chats, rooms] = await Promise.all([
    drafts.inspect(origin, forProfile(profile)),
    inspectDiscussionDrafts(origin, profile),
  ])
  if (!chats || !rooms || chats.some((row) => !/^[a-f0-9]{64}$/i.test(row.actor.slice(profile.length + 1)))) return
  const rows: RecordView[] = [
    ...chats.map(({ resource, actor, value }) => ({
      kind: "chatDraft" as const, resource, actor, text: value, ids: [], pending: false,
    })),
    ...rooms.flatMap(({ resource, actor, value }) => {
      const room = { kind: "roomDraft" as const, resource, actor }
      const rows = [{ ...room, text: value.text, ids: value.ids, pending: !!value.pending }]
      if (value.edit && (value.edit.text || value.edit.ids.length))
        rows.push({ ...room, text: value.edit.text, ids: value.edit.ids, pending: false })
      return rows
    }),
  ]
  const revision = crypto.createHash("sha256").update(JSON.stringify([origin, profile, chats, rooms])).digest("hex")
  return { profile, origin, rows, revision }
}

export function returnDraftReview(chat: Conversation, scope: () => string | undefined) {
  const snapshot = signal<Awaited<ReturnType<typeof inspect>>>(undefined)
  const failed = signal(false)
  const shown = signal(-1), accepted = signal<number[]>([])
  let generation = 0
  cleanup(() => { generation++ })
  const current = () => {
    const saved = snapshot()
    return saved && saved.profile === scope() && saved.origin === chat.base() ? saved : undefined
  }
  const ready = () => !!current()?.rows.every((_, index) => accepted().includes(index))
  async function load() {
    const seq = ++generation, profile = scope(), origin = chat.base()
    snapshot.set(undefined)
    accepted.set([])
    shown.set(-1)
    failed.set(false)
    if (!profile) return
    chat.flushForReturn()
    const next = await inspect(origin, profile).catch(() => undefined)
    if (seq !== generation || profile !== scope() || origin !== chat.base()) return
    if (!next) failed.set(true)
    else snapshot.set(next)
  }
  effect(() => {
    scope()
    chat.base()
    untracked(() => void load())
  })
  function verification() {
    const saved = current()
    if (!saved || !ready()) return
    const { profile, origin, revision } = saved
    // The settings panel is unmounted while the separate stop page is open.
    // Re-read both stores immediately before stopping the writer.
    return async () => {
      const latest = await inspect(origin, profile).catch(() => undefined)
      return latest?.revision === revision && profile === scope() && origin === chat.base()
    }
  }
  return { current, shown, accepted, ready, failed, load, verification }
}

const label = (id: string) => id.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "�")
export function ReturnDraftReview(props: {
  chat: Conversation
  review: ReturnType<typeof returnDraftReview>
  locked: () => boolean
}) {
  const r = props.review, chat = props.chat
  const canOpen = (item: RecordView) => safeId(item.resource) && (item.kind === "chatDraft"
    ? chat.list().some((row) => row.id === item.resource)
    : chat.features().includes(roomFeature))
  function open(index: number) {
    const saved = r.current(), item = saved?.rows[index]
    if (!saved || !item || props.locked() || !canOpen(item)) return
    if (item.kind === "chatDraft") {
      chat.select(item.resource)
      chat.panel.set(null)
    } else {
      chat.reviewRoom.set({ profile: saved.profile, resource: item.resource, actor: item.actor })
      chat.panel.set("discussions")
    }
  }
  return (
    <>
      <If when={!r.current()}>
        <Text class="text-sm text-muted-foreground">{t(r.failed() ? "draftsChanged" : "checkingDrafts")}</Text>
        <If when={r.failed()}>
          <Button id="return-drafts-retry" compact label={t("retry")} onPress={() => void r.load()} />
        </If>
      </If>
      <If when={!!r.current()?.rows.length}>
        <Text class="text-sm text-foreground">{t("reviewDrafts")}</Text>
        <Each of={r.current()?.rows.map((item, index) => ({ ...item, index })) ?? []} key={(row) => row.index}>
          {(row) => (
            <View class="w-full gap-2 rounded-lg bg-muted p-3">
              <Text class="text-sm font-semibold text-foreground">{t(row().kind) + " · " + label(row().resource)}</Text>
              <If when={row().pending}>
                <Text testID={"return-draft-pending-" + row().index} class="text-sm text-destructive">{t("deliveryUnknown")}</Text>
              </If>
              <View class="flex-row flex-wrap gap-2">
                <Button id={"return-draft-view-" + row().index} compact
                  label={t(r.shown() === row().index ? "hideDraft" : "viewDraft")}
                  onPress={() => r.shown.set(r.shown() === row().index ? -1 : row().index)} />
                <If when={canOpen(row())}>
                  <Button id={"return-draft-open-" + row().index} compact label={t("openDraft")}
                    disabled={props.locked()} onPress={() => open(row().index)} />
                </If>
              </View>
              <If when={r.shown() === row().index}>
                <View selectable class="gap-1">
                  <If when={row().ids.length > 0}>
                    <Text class="text-xs text-muted-foreground">{"@" + row().ids.map(label).join(" @")}</Text>
                  </If>
                  <Text class="text-sm text-foreground">{row().text}</Text>
                </View>
              </If>
              <Checkbox id={"return-draft-accept-" + row().index} label={t("draftChecked")}
                disabled={r.shown() !== row().index && !r.accepted().includes(row().index)}
                checked={r.accepted().includes(row().index)}
                onChange={(checked) => {
                  const index = row().index
                  r.accepted.update((ids) => checked ? [...ids, index] : ids.filter((id) => id !== index))
                }} />
            </View>
          )}
        </Each>
      </If>
    </>
  )
}
