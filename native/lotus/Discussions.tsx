import { Button, Card, Icon, IconButton, Menu, Modal, SelectField, TextField, type Choice } from "../lotus-kit"
import { Text, Scroll, View, signal, computed, cleanup, untracked, windowSize, type ScrollRef } from "nsh"
import { text, localize as l } from "./preferences"
import { DiscussionInput } from "./DiscussionInput"
import { LinkedMarkdown } from "./LinkActions"
import { discussionRecovery, draftKey } from "./DiscussionRecovery"
import { blankDraft as empty, mentionLabels, received, reviseDraft, type RoomDraft as Draft } from "./DiscussionDraft"
import { DeliveryNotice, DeliveryReview } from "./DiscussionDelivery"
import { DiscussionDialog, type DialogChoice } from "./DiscussionDialog"
import {
  discussionService,
  roomFeature,
  roomError,
  fits,
  targets,
  postFor,
  type Binding,
  type RoomMessage,
  type Member,
  type RoomActivity,
} from "./DiscussionService"
import { ensure } from "./ProjectService"
import { nativeProfileScope, profileAvailable } from "./ProfileIdentity"
import { handoffText } from "./locales/handoff"

interface Host {
  base(): string
  owner(): boolean
  localRecovery?(): boolean
  reviewRoom?: { (): { profile: string; resource: string; actor: string } | undefined; set(value: undefined): void }
  features(): string[]
  selected(): string
  select(id: string): void
  busy(): boolean
  connecting(): boolean
  panel: { set(panel: null): void }
}
const muted = "text-sm text-muted-foreground"
const control = "flex-row items-center gap-2"
const stamp = (v?: string | null) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toLocaleString() : "")
function recipients(m: RoomMessage, members: Member[]) {
  return targets(m.post)
    .map(
      (id) =>
        "@" +
        (m.mention_members?.find((v) => v.id === id)?.name ||
          m.mention_name ||
          members.find((v) => v.id === id)?.name ||
          l("已离开成员", "Former member", "已離開的成員", "退出したメンバー", "Ancien membre", "पूर्व सदस्य")),
    )
    .join(" ")
}
export function Discussions(props: { chat: Host }) {
  const c = props.chat
  return (
    <If
      when={!!c.base() && profileAvailable(c.base()) && c.owner() && c.features().includes(roomFeature)}
      else={
        <View class="flex-1 items-center justify-center gap-4 bg-background">
          <Text class={muted}>请连接到支持讨论组的 Bamboo 所有者账户。</Text>
          <Button id="discussion-back" label="返回会话" onPress={() => c.panel.set(null)} />
        </View>
      }
    >
      <Each
        of={[
          JSON.stringify([
            c.base(), nativeProfileScope(c.base()),
            c
              .features()
              .filter((f) => f.startsWith("agent_discussion"))
              .sort(),
          ]),
        ]}
        key={(v) => v}
      >
        {() => <Rooms chat={c} />}
      </Each>
    </If>
  )
}
function Rooms(props: { chat: Host }) {
  const c = props.chat,
    base = c.base()
  let live = true,
    revision = 0,
    polling = false,
    scroll: ScrollRef | undefined,
    frame: number | undefined,
    follow = true,
    last = 0
  const profile = nativeProfileScope(base)
  const valid = () => live && base === c.base() && profileAvailable(base) && profile === nativeProfileScope(base) &&
    c.owner() && c.features().includes(roomFeature) && !c.connecting()
  const api = discussionService(base, c.features(), valid)
  const recovery = discussionRecovery(base, c.localRecovery?.() === true)
  const rows = signal<Binding[]>([]),
    chosen = signal(""),
    members = signal<Member[]>([]),
    messages = signal<RoomMessage[]>([])
  const active = computed(() => rows().find((b) => b.group_id === chosen()))
  // A controlled value alone leaves the previous room's native Undo stack intact.
  const editorRoom = computed(() => {
    const room = active()
    return room ? [room] : []
  })
  const archive = signal(false),
    roster = signal(false),
    menu = signal(false),
    busy = signal(false),
    q = signal(""),
    notice = signal(""),
    error = signal("")
  const dialog = signal<DialogChoice | null>(null),
    draft = signal<Draft>(empty()),
    recovered = signal(false),
    confirmed = signal(false)
  const drafts = new Map<string, Draft>(),
    activity = signal<RoomActivity[]>([]),
    seen = signal(new Map<string, number>())
  const leaving = signal<string | null>(null)
  const reviewing = signal<Draft | null>(null)
  const editor = () => draft().edit ?? draft()
  const desktop = () => windowSize().width >= 800
  const canManage = () => !!active() && api.has("management") && Number.isSafeInteger(active()?.revision)
  const unavailable = () => busy() || !!dialog() || c.busy() || c.connecting()
  const blocked = () => unavailable() || !!reviewing()
  const filtered = computed(() => rows().filter((b) => b.title.toLowerCase().includes(q().trim().toLowerCase())))
  const dirty = () => Array.from(drafts.values()).some((d) => !!d.text || !!d.ids.length || !!d.pending)
  function display(room: Binding, value: Draft) {
    drafts.set(draftKey(room), value)
    draft.set(value)
  }
  function updateDraft(value: Draft) {
    const room = active()
    if (!room || !valid()) return
    display(room, value)
    void recovery.save(room, value)
  }
  function revise(text: string, ids: string[]) {
    if (canEdit()) updateDraft(reviseDraft(draft(), text, ids))
  }
  // A send must never race an unsaved operation or silently overwrite the
  // next draft. Recheck the same membership after the ordered storage write.
  async function record(room: Binding, value: Draft) {
    const before = draft()
    const current = () => valid() && active() === room && draft() === before
    if (!current()) return false
    if (recovery.enabled && (await recovery.save(room, value, current)) !== "saved") {
      if (current()) error.set(handoffText("roomStorageError"))
      return false
    }
    if (!current()) return false
    display(room, value)
    return true
  }
  const canEdit = () => recovered() && !blocked() && leaving() === null && confirmed()
  const composed = () => editor().text.trim()
  const labeledMembers = computed(() => mentionLabels(members()))
  const toName = (id: string) => labeledMembers().find((m) => m.id === id)?.name
  const canSend = () =>
    canEdit() &&
    !draft().edit &&
    !!composed() &&
    fits(composed(), 4096) &&
    (editor().ids.length <= 1 || api.has("multi_mentions")) &&
    editor().ids.every((id) => !!toName(id))
  const items = computed(() =>
    labeledMembers()
      .filter((m) => m.id !== active()?.member.id)
      .map((m) => ({
        value: m.id,
        label: "@" + m.name + (m.role ? " · " + m.role : ""),
        disabled: editor().ids.includes(m.id),
      })),
  )
  const first = () => messages()[0]?.sequence ?? 1
  const latest = () => messages().at(-1)?.sequence ?? 0
  const unread = (b: Binding) => {
    const marker = seen().get(draftKey(b))
    return (
      marker !== undefined &&
      !!activity().find(
        (a) => a.group_id === b.group_id && a.member_id === b.member.id && a.last_incoming_sequence > marker,
      )
    )
  }
  const choices = computed<Choice[]>(() => {
    if (!canManage()) return []
    return archive()
      ? [{ id: "restore", label: text("discussion_manage_restore") }]
      : [
          { id: "rename", label: text("rename_0d0cbac2") },
          { id: "move", label: "移动到项目" },
          { id: "archive", label: text("archive_5292ab1a") },
          { id: "delete", label: "删除讨论组", danger: true },
        ]
  })
  function tail() {
    if (!follow || frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      if (live && follow) scroll?.scrollToEnd({ animated: false })
    })
  }
  const mark = () => {
    const room = active()
    if (room && !archive() && !roster() && follow && confirmed() && seen().get(draftKey(room)) !== latest()) {
      seen.set(new Map(seen()).set(draftKey(room), latest()))
      recovery.read(room, latest())
    }
  }
  function reset() {
    revision++
    reviewing.set(null)
    members.set([])
    messages.set([])
    confirmed.set(false)
    roster.set(false)
    menu.set(false)
    follow = true
    last = 0
    draft.set(empty())
  }
  function suspend() {
    reset()
    rows.set([])
    chosen.set("")
    dialog.set(null)
    leaving.set(null)
    activity.set([])
  }
  function denied(e: Error) {
    const choice = dialog()
    if (!valid() || !choice) return
    const room = choice.room
    if (e.message !== "inviteDenied" || choice.action !== "invite" || !room) {
      fail(e)
      return
    }
    suspend()
    void run(async () => {
      await refresh(room.group_id, false, { resource: room.group_id, actor: room.member.id })
      if (valid() && active())
        error.set(l(
          "无法创建来宾邀请。请检查远程访问和密码设置。",
          "Could not create a guest invitation. Check remote access and password settings.",
          "無法建立來賓邀請。請檢查遠端存取和密碼設定。",
          "ゲストを招待できません。リモートアクセスとパスワードの設定を確認してください。",
          "Impossible d’inviter un participant. Vérifiez les paramètres d’accès à distance et de mot de passe.",
          "अतिथि का आमंत्रण नहीं बन सका। रिमोट एक्सेस और पासवर्ड की सेटिंग जाँचें।",
        ))
    })
  }
  function fail(e: unknown, write = false) {
    if (!valid()) return
    if (e instanceof Error && e.message === "missing") {
      const room = active()
      if (room) {
        // An archived room also returns 404. Only an acknowledged delete
        // can remove the saved post and its separate edit.
        reset()
        chosen.set("")
        rows.update((list) => list.filter((r) => r.group_id !== room.group_id))
      }
    }
    if (e instanceof Error && (e.message === "lost" || e.message === "unverified")) {
      suspend()
      if (e.message === "lost") {
        drafts.clear()
        recovery.forget()
      }
    }
    error.set(roomError(e, write))
  }
  async function run(operation: () => Promise<void>, write = false) {
    if (blocked() || !valid()) return
    busy.set(true)
    error.set("")
    notice.set("")
    ++revision
    try {
      await operation()
    } catch (e) {
      fail(e, write)
    } finally {
      if (live) busy.set(false)
    }
  }
  async function read(mode: "initial" | "older" | "next", guard = revision) {
    const room = active()
    if (!room || archive()) return
    const before = first(),
      after = mode === "initial" ? undefined : mode === "older" ? Math.max(0, before - 33) : latest()
    const result = await api.read(room, after)
    if (!valid() || guard !== revision || active()?.group_id !== room.group_id) return
    if (mode === "older") {
      const older = result.messages.filter((m) => m.sequence < before)
      ensure(older.length === before - after! - 1)
      follow = false
      messages.set([...older, ...messages()])
    } else {
      members.set(result.members)
      if (mode === "initial") {
        draft.set(drafts.get(draftKey(room)) ?? empty())
        messages.set(result.messages)
      } else if (result.messages.length) messages.set([...messages(), ...result.messages])
      confirmed.set(true)
    }
    if (recovered() && received(draft(), room.member.id, result.messages)) {
      updateDraft(draft().edit ?? empty())
      error.set("")
    }
    if (mode !== "older") mark()
  }
  async function choose(id: string) {
    reset()
    chosen.set(id)
    const room = active()
    if (!room) return
    await read("initial")
  }
  async function refresh(id = chosen(), past = archive(), review?: { resource: string; actor: string }) {
    suspend()
    archive.set(past)
    const list = await api.rooms(past)
    if (!valid()) return
    const updated = new Map(seen())
    const restored = await recovery.hydrate(list, drafts, updated)
    if (!valid()) return
    recovered.set(restored)
    rows.set(list)
    for (const b of list)
      if (!updated.has(draftKey(b))) {
        updated.set(draftKey(b), b.last_sequence ?? 0)
        recovery.read(b, b.last_sequence ?? 0)
      }
    seen.set(updated)
    if (review && !list.some((b) => b.group_id === review.resource && b.member.id === review.actor)) {
      notice.set(handoffText("roomUnavailable"))
      return
    }
    await choose(review?.resource ?? list.find((b) => b.group_id === id)?.group_id ?? list[0]?.group_id ?? "")
    if (valid() && !past && api.has("activity")) {
      const guard = revision
      void api
        .activity()
        .then((data) => {
          if (valid() && revision === guard) activity.set(data)
        })
        .catch((e) => {
          if (valid() && guard === revision && e instanceof Error && e.message === "lost") fail(e)
        })
    }
  }
  function finish(room: Binding | null, note?: string) {
    const choice = dialog()
    if (!choice || !live) return
    if (!room && choice.room) {
      drafts.delete(draftKey(choice.room))
      recovery.forget(choice.room)
    }
    dialog.set(null)
    q.set("")
    void run(async () => {
      await refresh(room?.group_id ?? "", choice.action === "archive" ? false : !!room?.archived)
      if (live && note) notice.set(note)
    })
  }
  function edit(action: DialogChoice["action"], member?: Member) {
    if (blocked()) return
    const room = active()
    if (action === "guest" || action === "revoke") {
      if (!room || !member) return
      void run(async () => {
        const guest = (await api.guests(room)).find((g) => g.member.id === member.id)
        ensure(guest)
        if (valid()) dialog.set({ action, member: guest.member, room, guest })
      })
    } else dialog.set({ action, room: action === "create" ? undefined : room, member })
  }
  function leave(id = "") {
    if (blocked()) return
    if (dirty()) {
      leaving.set(id)
      return
    }
    if (id) c.select(id)
    c.panel.set(null)
  }
  async function keepAndLeave() {
    const id = leaving()
    if (id === null) return
    const result = await recovery.keep(drafts)
    if (!valid() || leaving() !== id) return
    if (result === "saved") {
      if (id) c.select(id)
      c.panel.set(null)
      return
    }
    leaving.set(null)
    error.set(
      result === "invalid"
        ? l(
            "草稿未保存。请缩短超过 8,192 个字符的草稿，并检查提及的成员。",
            "Drafts not saved. Shorten drafts over 8,192 characters and check mentions.",
            "草稿未儲存。請縮短超過 8,192 個字元的草稿，並檢查提及的成員。",
            "保存できませんでした。8,192 文字を超える下書きを短くし、メンションを確認してください。",
            "Brouillons non enregistrés. Raccourcissez ceux de plus de 8 192 caractères et vérifiez les mentions.",
            "ड्राफ़्ट सहेजे नहीं गए। 8,192 से ज़्यादा वर्ण वाले ड्राफ़्ट छोटे करें और उल्लेख जाँचें।",
          )
        : result === "full"
          ? l(
              "本机最多保留 16 份讨论草稿。请先发送或清空部分草稿。",
              "This device can keep up to 16 discussion drafts. Send or clear some first.",
              "本機最多保留 16 份討論草稿。請先送出或清空部分草稿。",
              "この端末には下書きを 16 件まで保存できます。先にいくつか送信または消去してください。",
              "Cet appareil peut garder 16 brouillons de discussion. Envoyez-en ou effacez-en quelques-uns.",
              "इस डिवाइस पर चर्चा के 16 ड्राफ़्ट रख सकते हैं। पहले कुछ भेजें या हटाएँ।",
            )
          : l(
              "无法保存全部草稿。请检查本机存储空间或复制内容后重试。",
              "Could not save all drafts. Check device storage or copy your text and try again.",
              "無法儲存全部草稿。請檢查本機儲存空間或複製內容後再試。",
              "下書きをすべて保存できませんでした。空き容量を確認するか、内容をコピーして再試行してください。",
              "Certains brouillons n’ont pas été enregistrés. Vérifiez le stockage ou copiez le texte et réessayez.",
              "सभी ड्राफ़्ट सहेजे नहीं जा सके। स्टोरेज जाँचें या टेक्स्ट कॉपी करके फिर कोशिश करें।",
            ),
    )
  }
  function jump(id: string, birth: string) {
    void run(async () => {
      await api.checkSession(id, birth)
      if (!valid()) return
      if (dirty()) leaving.set(id)
      else {
        c.select(id)
        c.panel.set(null)
      }
    })
  }
  function review() {
    if (!canEdit() || !draft().pending) return
    ++revision
    reviewing.set(draft())
  }
  function resolveReviewed() {
    const room = active(), reviewed = reviewing()
    if (!room || !reviewed || unavailable() || reviewed !== draft() || !valid()) return
    reviewing.set(null)
    void run(async () => { await record(room, reviewed.edit ?? empty()) })
  }
  async function send() {
    const room = active()
    if (!room || !canSend()) return
    const post = postFor(composed(), draft().ids, draft().pending)
    await run(async () => {
      if (!(await record(room, { ...draft(), pending: post }))) return
      await api.post(room, post)
      if (!valid() || active() !== room || draft().pending?.operation_id !== post.operation_id) return
      updateDraft(draft().edit ?? empty())
      follow = true
      try {
        await read("next")
      } catch (e) {
        fail(e)
        if (valid())
          notice.set(
            l(
              "消息已发送，等待刷新。",
              "Message sent. Waiting for an update.",
              "訊息已傳送，等待更新。",
              "送信しました。更新を待っています。",
              "Message envoyé. En attente de mise à jour.",
              "संदेश भेज दिया गया है। अपडेट का इंतज़ार है।",
            ),
          )
      }
    }, true)
  }
  async function poll() {
    if (!valid() || blocked() || leaving() !== null || polling || archive() || !active() || !confirmed()) return
    polling = true
    const guard = revision
    try {
      await read("next", guard)
      if (api.has("activity") && guard === revision) {
        const data = await api.activity()
        if (valid() && guard === revision) activity.set(data)
      }
    } catch (e) {
      if (guard === revision && !(e instanceof Error && e.message === "stale")) fail(e)
    } finally {
      polling = false
    }
  }
  const timer = setInterval(() => void poll(), 4500)
  cleanup(() => {
    live = false
    ++revision
    clearInterval(timer)
    drafts.clear()
    if (frame !== undefined) cancelAnimationFrame(frame)
  })
  untracked(() => {
    const review = c.reviewRoom?.()
    c.reviewRoom?.set(undefined)
    void run(() => refresh("", false, review && review.profile === profile ? review : undefined))
  })
  return (
    <View class="flex-1 bg-background" testID="discussions-page">
      <View class="h-14 flex-row items-center gap-2 border-b border-border px-4">
        <IconButton
          id="discussion-back"
          icon="arrowLeft"
          label="返回会话"
          disabled={blocked()}
          onPress={() => leave()}
        />
        <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">{text("discussion_title")}</Text>
        <If when={api.has("management")}>
          <Button
            id="discussion-archive"
            compact
            label={archive() ? "返回列表" : text("archived_82395d42")}
            disabled={blocked()}
            onPress={() => void run(() => refresh("", !archive()))}
          />
        </If>
        <Button
          id="discussion-create"
          compact
          variant="primary"
          label="新建"
          disabled={blocked() || archive()}
          onPress={() => edit("create")}
        />
        <IconButton
          id="discussion-refresh"
          icon="refresh"
          label="刷新讨论组"
          disabled={blocked()}
          onPress={() => void run(() => refresh())}
        />
      </View>
      <View class={desktop() ? "min-h-0 flex-1 flex-row" : "min-h-0 flex-1"}>
        <If
          when={desktop()}
          else={
            <If when={!!rows().length}>
              <View class="border-b border-border bg-sidebar p-3">
                <SelectField
                  id="discussion-picker"
                  compact
                  label={text("discussion_title")}
                  searchable
                  disabled={blocked()}
                  value={chosen()}
                  options={rows().map((b) => ({ value: b.group_id, label: "# " + b.title }))}
                  onChange={(v) => void run(() => choose(v))}
                />
              </View>
            </If>
          }
        >
          <View class="w-[244px] gap-3 border-r border-border bg-sidebar px-3 py-4">
            <TextField
              testID="discussion-search"
              accessibilityLabel="搜索讨论组"
              placeholder="搜索讨论组"
              value={q()}
              onChange={(e) => q.set(e.value)}
            />
            <Scroll class="min-h-0 flex-1">
              <Each of={filtered()} key={(r) => r.group_id}>
                {(r) => (
                  <View
                    role="button"
                    accessible
                    focusable
                    accessibilityLabel={r().title}
                    accessibilityState={{ selected: r().group_id === chosen() }}
                    testID={"room-" + r().group_id}
                    disabled={blocked()}
                    class={
                      chosen() === r().group_id
                        ? "mb-1 flex-row items-center gap-2 rounded-xl bg-accent px-3 py-3"
                        : "mb-1 flex-row items-center gap-2 rounded-xl px-3 py-3 hover:bg-accent focus:bg-accent"
                    }
                    onPress={() => void run(() => choose(r().group_id))}
                  >
                    <Text class="text-base text-muted-foreground">#</Text>
                    <View class="min-w-0 flex-1 gap-1">
                      <Text class="truncate text-sm font-medium text-foreground">{r().title}</Text>
                      <If when={!!r().last_message_at}>
                        <Text class="truncate text-xs text-muted-foreground">{stamp(r().last_message_at)}</Text>
                      </If>
                    </View>
                    <If when={unread(r())}>
                      <View
                        testID={"room-unread-" + r().group_id}
                        accessible
                        accessibilityLabel={text("sidebar_unread_short")}
                        class="size-2 rounded-full bg-primary"
                      />
                    </If>
                  </View>
                )}
              </Each>
              <If when={!!q() && !filtered().length}>
                <Text class={muted}>无匹配讨论组</Text>
              </If>
            </Scroll>
          </View>
        </If>
        <View class="min-h-0 min-w-0 flex-1">
          <If when={!!error()}>
            <Text testID="discussion-error" class="px-4 py-2 text-sm text-destructive">
              {error()}
            </Text>
          </If>
          <If when={!!notice()}>
            <Text class="px-4 py-2 text-sm text-muted-foreground">{notice()}</Text>
          </If>
          <If
            when={!!active()}
            else={
              <View class="flex-1 items-center justify-center gap-3">
                <Icon name="chat" size={26} />
                <Text class={muted}>
                  {busy()
                    ? text("loading_4927a53b")
                    : error()
                      ? "请检查连接后刷新"
                      : archive()
                        ? "没有已归档的讨论组"
                        : "新建讨论组，邀请不同会话的成员协作。"}
                </Text>
              </View>
            }
          >
            <View class="min-h-14 flex-row items-center gap-2 border-b border-border px-4 py-2">
              <Text class="min-w-0 flex-1 truncate text-base font-semibold text-foreground">
                {"# " + active()?.title}
              </Text>
              <If when={!archive()}>
                <Button
                  id="room-roster"
                  compact
                  label={roster() ? text("messages_4da199fa") : "成员 (" + members().length + ")"}
                  disabled={blocked() || !confirmed()}
                  onPress={() => {
                    roster.set(!roster())
                    if (!roster()) {
                      follow = true
                      tail()
                      mark()
                    }
                  }}
                />
              </If>
              <If when={canManage()}>
                <Menu
                  id="room-actions"
                  open={menu()}
                  setOpen={menu.set}
                  options={choices()}
                  choose={(id) => edit(id as DialogChoice["action"])}
                  align="end"
                  trigger={
                    <View
                      testID="room-menu"
                      accessible
                      role="button"
                      focusable
                      disabled={blocked()}
                      accessibilityLabel="管理讨论组"
                      class="size-8 items-center justify-center rounded-lg hover:bg-accent"
                    >
                      <Icon name="more" />
                    </View>
                  }
                />
              </If>
            </View>
            <If when={archive()}>
              <View class="flex-1 items-center justify-center gap-3">
                <Text class={muted}>恢复后可查看消息和成员。</Text>
                <If when={canManage()}>
                  <Button
                    id="room-restore"
                    label={text("discussion_manage_restore")}
                    disabled={blocked()}
                    onPress={() => edit("restore")}
                  />
                </If>
              </View>
            </If>
            <If when={roster() && !archive()}>
              <Scroll class="min-h-0 flex-1 bg-muted/38">
                <View class="mx-auto w-full max-w-[780px] gap-3 p-4">
                  <View class="flex-row flex-wrap gap-2">
                    <If when={!!active()?.can_add_members}>
                      <Button
                        id="room-add"
                        compact
                        variant="primary"
                        label="添加成员"
                        disabled={blocked()}
                        onPress={() => edit("add")}
                      />
                    </If>
                    <If when={api.has("guests")}>
                      <Button
                        id="room-invite"
                        compact
                        label={text("discussion_guest_invite")}
                        disabled={blocked()}
                        onPress={() => edit("invite")}
                      />
                    </If>
                  </View>
                  <Each of={members()} key={(m) => m.id}>
                    {(m) => {
                      const link = () => active()?.local_members.find((l) => l.member_id === m().id)
                      return (
                        <Card gap={2}>
                          <Text class="text-sm font-medium text-foreground">
                            {m().name + (m().guest_kind ? " · 来宾" : link()?.auto_participate ? " · 自动参与" : "")}
                          </Text>
                          <Text class={muted}>{m().role || "未指定职责"}</Text>
                          <View class="flex-row flex-wrap gap-2">
                            <If when={!!link()}>
                              <Button
                                id={"room-open-" + m().id}
                                compact
                                label="打开会话"
                                disabled={blocked()}
                                onPress={() => jump(link()!.session_id, link()!.session_birth)}
                              />
                              <If when={!!active()?.can_manage_members}>
                                <Button
                                  id={"room-edit-" + m().id}
                                  compact
                                  label="编辑职责"
                                  disabled={blocked()}
                                  onPress={() => edit("edit", m())}
                                />
                                <If when={m().id !== active()?.member.id}>
                                  <Button
                                    id={"room-remove-" + m().id}
                                    compact
                                    label="移出"
                                    disabled={blocked()}
                                    onPress={() => edit("remove", m())}
                                  />
                                </If>
                              </If>
                            </If>
                            <If when={!!m().guest_kind && api.has("guests")}>
                              <Button
                                id={"room-guest-" + m().id}
                                compact
                                label={text("discussion_guest_permissions")}
                                disabled={blocked()}
                                onPress={() => edit("guest", m())}
                              />
                              <Button
                                id={"room-revoke-" + m().id}
                                compact
                                label="撤销"
                                disabled={blocked()}
                                onPress={() => edit("revoke", m())}
                              />
                            </If>
                          </View>
                        </Card>
                      )
                    }}
                  </Each>
                </View>
              </Scroll>
            </If>
            <If when={!roster() && !archive()}>
              <Scroll
                testID="room-feed"
                class="min-h-0 flex-1"
                ref={(v) => {
                  scroll = v
                }}
                onScroll={(e) => {
                  if (e.contentSize.height - e.offset.y - e.size.height < 56) {
                    follow = true
                    mark()
                  } else if (e.offset.y < last) follow = false
                  last = e.offset.y
                }}
              >
                <View class="mx-auto w-full max-w-[864px] gap-4 p-5" onLayout={tail}>
                  <If when={first() > 1}>
                    <Button
                      id="room-older"
                      compact
                      label={text("load_earlier_messages")}
                      disabled={blocked()}
                      onPress={() => void run(() => read("older"))}
                    />
                  </If>
                  <If when={confirmed() && !messages().length}>
                    <Text class={muted}>
                      {l(
                        "还没有消息，发送第一条消息开始讨论。",
                        "No messages yet. Send the first one to start the discussion.",
                        "尚無訊息。傳送第一則訊息以開始討論。",
                        "まだメッセージがありません。最初のメッセージを送ってみましょう。",
                        "Aucun message. Envoyez le premier pour démarrer la discussion.",
                        "अभी कोई संदेश नहीं है। चर्चा शुरू करने के लिए पहला संदेश भेजें।",
                      )}
                    </Text>
                  </If>
                  <Each of={messages()} key={(m) => chosen() + "-" + m.sequence}>
                    {(m) => (
                      <View class="flex-row gap-3">
                        <View class="size-8 items-center justify-center rounded-xl bg-muted">
                          <Text class="text-sm font-medium text-foreground">{Array.from(m().author.name)[0]}</Text>
                        </View>
                        <View class="min-w-0 flex-1 gap-1.5">
                          <View class="flex-row flex-wrap items-center gap-2">
                            <Text class="text-sm font-medium text-foreground">
                              {m().kind === "human" && m().author.id === active()?.member.id
                                ? text("discussion_you")
                                : m().author.name}
                            </Text>
                            <Text class="text-xs text-muted-foreground">{stamp(m().created_at)}</Text>
                          </View>
                          <If when={!!targets(m().post).length}>
                            <Text class="text-sm font-medium text-primary">{recipients(m(), members())}</Text>
                          </If>
                          <LinkedMarkdown chat={c} id={"room-message-" + m().sequence} content={m().post.text} />
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </Scroll>
              <View class="mx-auto w-full max-w-[864px] px-4 pb-4">
                <View class="gap-2 rounded-2xl border border-input bg-card p-3 shadow-sm">
                  <If when={!recovered()}>
                    <Text testID="room-recovery-error" class="text-sm text-destructive">{handoffText("roomReadError")}</Text>
                  </If>
                  <If when={!!draft().pending}>
                    <DeliveryNotice id="room-review" disabled={!canEdit()} review={review} />
                  </If>
                  <If when={!!editor().ids.length}>
                    <View class="flex-row flex-wrap gap-1">
                      <Each of={editor().ids} key={(id) => id}>
                        {(id) => (
                          <Button
                            id={"room-unmention-" + id()}
                            label={
                              "@" +
                              (toName(id()) ||
                                l(
                                  "已离开成员",
                                  "Former member",
                                  "已離開的成員",
                                  "退出したメンバー",
                                  "Ancien membre",
                                  "पूर्व सदस्य",
                                )) +
                              " ×"
                            }
                            compact
                            disabled={!canEdit()}
                            onPress={() => revise(editor().text, editor().ids.filter((v) => v !== id()))}
                          />
                        )}
                      </Each>
                    </View>
                  </If>
                  <Each of={editorRoom()} key={draftKey}>
                    {(room) => (
                      <DiscussionInput
                        id="room-body"
                        label={text("discussion_message")}
                        placeholder={l(
                          "发送消息，输入 @ 提及成员",
                          "Write a message, use @ to mention a member",
                          "傳送訊息，輸入 @ 提及成員",
                          "メッセージを入力。@ でメンバーを指定",
                          "Écrire un message, @ pour mentionner un membre",
                          "संदेश लिखें, सदस्य को टैग करने के लिए @ लिखें",
                        )}
                        readonly={!canEdit() || room() !== active()}
                        value={editor().text}
                        selected={editor().ids}
                        members={labeledMembers().filter((member) => member.id !== room().member.id)}
                        multiple={api.has("multi_mentions")}
                        onChange={(value, ids) => {
                          if (room() === active()) revise(value, ids)
                        }}
                        send={() => {
                          if (room() === active()) void send()
                        }}
                      />
                    )}
                  </Each>
                  <View class={control}>
                    <SelectField
                      id="room-mention"
                      compact
                      searchable
                      width={136}
                      label={text("discussion_mention")}
                      placeholder={l("@ 成员", "@ Member", "@ 成員", "@ メンバー", "@ Membre", "@ सदस्य")}
                      value=""
                      options={items()}
                      disabled={!canEdit() || editor().ids.length >= 24}
                      onChange={(id) => revise(editor().text, api.has("multi_mentions") ? [...editor().ids, id] : [id])}
                    />
                    <Text class="min-w-0 flex-1 text-xs text-muted-foreground">
                      {fits(composed(), 4096)
                        ? ""
                        : l(
                            "超过 4,096 字节",
                            "Over 4,096 bytes",
                            "超過 4,096 位元組",
                            "4,096 バイトを超えています",
                            "Plus de 4 096 octets",
                            "4,096 बाइट से ज़्यादा",
                          )}
                    </Text>
                    <Button
                      id="room-send"
                      compact
                      variant="primary"
                      label={draft().pending && !draft().edit ? text("retry_b8784c8d") : text("message_action_send")}
                      disabled={!canSend()}
                      onPress={() => void send()}
                    />
                  </View>
                </View>
              </View>
            </If>
          </If>
        </View>
      </View>
      <If when={!!dialog()}>
        <DiscussionDialog
          api={api}
          choice={dialog()!}
          current={c.selected()}
          close={() => dialog.set(null)}
          denied={denied}
          finish={finish}
        />
      </If>
      <If when={!!reviewing()}>
        <DeliveryReview
          draft={reviewing()}
          name={toName}
          disabled={unavailable() || reviewing() !== draft()}
          cancel={() => reviewing.set(null)}
          confirm={resolveReviewed}
        />
      </If>
      <If when={leaving() !== null}>
        <Modal
          title={l(
            "离开讨论组？",
            "Leave this discussion?",
            "離開討論群組？",
            "ディスカッションを離れますか？",
            "Quitter cette discussion ?",
            "यह चर्चा छोड़ें?",
          )}
          description={
            recovery.enabled
              ? l(
                  "还有未发送或尚未确认的消息，可在本机保留草稿 8 小时。",
                  "Some messages are unsent or unconfirmed. You can keep drafts on this device for 8 hours.",
                  "還有未傳送或未確認的訊息，可在本機保留草稿 8 小時。",
                  "未送信または送信未確認のメッセージがあります。下書きをこの端末に 8 時間保存できます。",
                  "Certains messages n’ont pas été envoyés ou confirmés. Vous pouvez conserver les brouillons sur cet appareil pendant 8 heures.",
                  "कुछ संदेश भेजे नहीं गए हैं या उनकी पुष्टि बाकी है। इस डिवाइस पर ड्राफ़्ट 8 घंटे तक रख सकते हैं।",
                )
              : l(
                  "还有未发送或尚未确认的消息。离开后本地草稿将丢失。",
                  "Some messages are unsent or unconfirmed. Leaving will discard your local drafts.",
                  "還有未傳送或未確認的訊息。離開後將清除本機草稿。",
                  "未送信または送信未確認のメッセージがあります。離れると端末の下書きは削除されます。",
                  "Certains messages n’ont pas été envoyés ou confirmés. Si vous quittez, vos brouillons locaux seront supprimés.",
                  "कुछ संदेश भेजे नहीं गए हैं या उनकी पुष्टि बाकी है। बाहर निकलने पर लोकल ड्राफ़्ट मिट जाएँगे।",
                )
          }
          action={l(
            "丢弃草稿并离开",
            "Discard drafts and leave",
            "捨棄草稿並離開",
            "下書きを破棄して離れる",
            "Supprimer les brouillons et quitter",
            "ड्राफ़्ट मिटाकर बाहर निकलें",
          )}
          danger
          disabled={blocked()}
          cancel={() => {
            if (!busy()) leaving.set(null)
          }}
          confirm={() => {
            if (blocked()) return
            recovery.discard()
            if (leaving()) c.select(leaving()!)
            c.panel.set(null)
          }}
        >
          <If when={recovery.enabled}>
            <Button
              id="discussion-keep"
              variant="outline"
              label={l(
                "保留草稿并离开",
                "Keep drafts and leave",
                "保留草稿並離開",
                "下書きを保存して離れる",
                "Conserver les brouillons et quitter",
                "ड्राफ़्ट रखकर बाहर निकलें",
              )}
              disabled={blocked()}
              onPress={() => void run(keepAndLeave)}
            />
          </If>
        </Modal>
      </If>
    </View>
  )
}
